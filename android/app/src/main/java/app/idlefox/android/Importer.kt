package app.idlefox.android

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SharedMemory
import android.os.SystemClock
import android.provider.OpenableColumns
import androidx.webkit.ProfileStore
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.concurrent.Executors

/**
 * Importa as contas do arquivo .idlefox da versão Windows. Vive fora da tela, que pode ser refeita no
 * meio. Nada do arquivo, das contas ou da senha vai para o relatório nem para o log.
 *
 * Cada conta importada ganha um perfil novo do WebView. A pasta dele recebe os arquivos antes do primeiro
 * uso, sem mexer no perfil da conta antiga, que o WebView não deixa trocar com o app aberto.
 */
object Importer {
    private enum class Phase { IDLE, OPENING, PASSWORD, WORKING, DONE }

    private class Prepared(val account: String, val storage: File, val cookies: List<ImportedCookie>)

    private const val SAVE_CHECK_MS = 500L
    private const val SAVE_LIMIT_MS = 15_000L

    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var phase = Phase.IDLE
    private var fileName = ""
    private var text = ""

    private fun folder(context: Context) = File(context.noBackupFilesDir, "importacao")
    private fun copy(context: Context) = File(folder(context), "arquivo")
    private fun staging(context: Context) = File(folder(context), "contas")
    private fun webViewDir(context: Context) = context.getDir("webview", Context.MODE_PRIVATE)

    /** Sobras de uma importação interrompida. Chamar antes do primeiro uso do WebView. */
    fun cleanUp(context: Context, unfinished: Set<String>) {
        folder(context).deleteRecursively()
        unfinished.forEach { File(webViewDir(context), it).deleteRecursively() }
    }

    /** O que a interface mostra. Em DONE e PASSWORD, `text` é o resultado ou o erro. */
    fun state(): JSONObject = JSONObject().put("phase", phase.name.lowercase()).put("file", fileName).put("text", text)

    private fun show(phase: Phase, text: String = "") {
        this.phase = phase
        this.text = text
        Games.onChange()
    }

    fun open(activity: Context, uri: Uri) {
        if (phase == Phase.OPENING || phase == Phase.WORKING) return
        val context = activity.applicationContext
        fileName = ""
        show(Phase.OPENING)
        worker.execute {
            var name = "arquivo escolhido"
            // Cópia (ainda cifrada) dentro do app: o original pode estar na nuvem, e é lido mais de uma vez.
            val error = try {
                context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0)?.let { found -> name = found }
                }
                folder(context).deleteRecursively()
                folder(context).mkdirs()
                val input = context.contentResolver.openInputStream(uri) ?: throw IOException()
                input.use { from -> copy(context).outputStream().use(from::copyTo) }
                if (Backup.isBackup(copy(context))) null else "Esse arquivo não é um backup do IdleFox."
            } catch (_: Exception) {
                "Não foi possível abrir o arquivo. Confira o espaço livre no celular e tente de novo."
            }
            if (error != null) folder(context).deleteRecursively()
            main.post {
                fileName = name
                if (error == null) show(Phase.PASSWORD) else show(Phase.DONE, error)
            }
        }
    }

    fun cancel(activity: Context) {
        if (phase != Phase.PASSWORD && phase != Phase.DONE) return
        val context = activity.applicationContext
        worker.execute { folder(context).deleteRecursively() }
        show(Phase.IDLE)
    }

    fun start(activity: Context, password: String) {
        if (phase != Phase.PASSWORD) return
        val context = activity.applicationContext
        show(Phase.WORKING)
        worker.execute {
            try {
                staging(context).deleteRecursively()
                val data = withScryptMemory { Backup.read(copy(context), password, staging(context), it) }
                val prepared = data.games.flatMap { it.accounts }.map {
                    val storage = File(staging(context), it.id)
                    Prepared(it.id, storage, readCookies(File(storage, COOKIES_FILE)))
                }
                main.post { install(context, data, prepared) }
            } catch (_: WrongPasswordException) {
                main.post { show(Phase.PASSWORD, "Senha incorreta ou arquivo danificado.") }
            } catch (_: Exception) {
                fail(context)
            } catch (_: OutOfMemoryError) {
                fail(context)
            }
        }
    }

    private fun fail(context: Context) {
        folder(context).deleteRecursively()
        main.post { show(Phase.DONE, "Não foi possível importar. Confira o espaço e a memória livres no celular e tente de novo. Suas contas não mudaram.") }
    }

    /** São 128 MB, mais do que muitos celulares deixam um app usar na memória comum do Java. */
    private fun <T> withScryptMemory(block: (java.nio.ByteBuffer) -> T): T {
        val memory = SharedMemory.create(null, Backup.SCRYPT_MEMORY)
        try {
            val buffer = memory.mapReadWrite()
            try {
                return block(buffer)
            } finally {
                SharedMemory.unmap(buffer)
            }
        } finally {
            memory.close()
        }
    }

    /**
     * Os cookies entram pelo CookieManager, e não copiando o arquivo: o WebView pode ter outra versão da tabela.
     */
    private fun readCookies(file: File): List<ImportedCookie> {
        if (!file.exists()) return emptyList()
        val now = Instant.now()
        val cookies = mutableListOf<ImportedCookie>()
        val flags = SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.NO_LOCALIZED_COLLATORS
        SQLiteDatabase.openDatabase(file.path, null, flags).use { db ->
            // O WebView não separa cookies por site de fora: em caso de repetição, fica o comum, que vem por último.
            db.rawQuery(
                "SELECT host_key, name, value, path, has_expires, expires_utc, is_secure, is_httponly, samesite FROM cookies" +
                    " WHERE NOT (value = '' AND length(encrypted_value) > 0) ORDER BY top_frame_site_key DESC, creation_utc",
                null,
            ).use {
                while (it.moveToNext()) {
                    cookies += ImportedCookie(
                        host = it.getString(0), name = it.getString(1), value = it.getString(2), path = it.getString(3),
                        expires = if (it.getInt(4) != 0) it.getLong(5) else null,
                        secure = it.getInt(6) != 0, httpOnly = it.getInt(7) != 0, sameSite = it.getInt(8),
                    )
                }
            }
        }
        return cookies.filterNot { it.expired(now) }
    }

    @SuppressLint("RequiresFeature") // a interface só oferece a importação se o recurso existir
    private fun install(context: Context, data: ImportedData, prepared: List<Prepared>) {
        val profiles = mutableMapOf<String, String>()
        try {
            if (Games.missingFeature) throw IOException()
            val store = ProfileStore.getInstance()
            val stamp = System.currentTimeMillis().toString(36)
            for (item in prepared) {
                val profile = "conta-${item.account}-$stamp"
                val before = folders(context)
                // Se o app fechar antes do fim, o perfil incompleto é apagado na próxima abertura.
                Games.discardLater(profile)
                val cookies = store.getOrCreateProfile(profile).cookieManager
                val created = (folders(context) - before).singleOrNull { it.startsWith("Profile ") } ?: throw IOException("pasta do perfil não encontrada")
                Games.markUnfinished(created)
                for (name in STORAGE_DIRS) {
                    val source = File(item.storage, name)
                    val target = File(File(webViewDir(context), created), name)
                    if (!source.exists()) continue
                    target.delete() // só apaga se estiver vazia
                    if (!source.renameTo(target)) throw IOException("não foi possível mover")
                }
                item.cookies.forEach { cookies.setCookie(it.url, it.header, null) }
                cookies.flush()
                profiles[item.account] = profile
            }
        } catch (_: Exception) {
            worker.execute { fail(context) }
            return
        }
        waitForProfiles(context, profiles.values, SystemClock.elapsedRealtime() + SAVE_LIMIT_MS) { finish(context, data, profiles) }
    }

    private fun folders(context: Context) = webViewDir(context).listFiles { file -> file.isDirectory }.orEmpty().map { it.name }.toSet()

    /**
     * O WebView leva uns 10 segundos para gravar a lista de perfis. Se as contas fossem trocadas antes e o app
     * fechasse, ele esqueceria quais pastas são de quem.
     */
    private fun waitForProfiles(context: Context, names: Collection<String>, limit: Long, done: () -> Unit) {
        val saved = try {
            val list = File(webViewDir(context), "pref_store").readText()
            names.all { it in list }
        } catch (_: IOException) {
            false
        }
        if (saved || SystemClock.elapsedRealtime() >= limit) return done()
        main.postDelayed({ waitForProfiles(context, names, limit, done) }, SAVE_CHECK_MS)
    }

    private fun finish(context: Context, data: ImportedData, profiles: Map<String, String>) {
        Games.import(data.games, profiles)
        if (Games.running.isEmpty()) context.stopService(Intent(context, GameService::class.java))
        worker.execute { folder(context).deleteRecursively() }
        val count = profiles.size
        val result = when (count) {
            0 -> "Nenhuma conta para importar nesse arquivo."
            1 -> "1 conta importada. Ela chega desligada: toque nela para ligar."
            else -> "$count contas importadas. Elas chegam desligadas: toque em cada uma para ligar."
        }
        val skipped = when (data.skipped) {
            0 -> ""
            1 -> " 1 conta ficou de fora: o jogo dela é uma pasta do PC, que não abre no celular."
            else -> " ${data.skipped} contas ficaram de fora: os jogos delas são pastas do PC, que não abrem no celular."
        }
        show(Phase.DONE, result + skipped)
    }
}
