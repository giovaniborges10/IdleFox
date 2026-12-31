package app.idlefox.android

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.content.Context
import android.content.MutableContextWrapper
import android.content.SharedPreferences
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Message
import android.os.SystemClock
import android.util.Base64
import android.graphics.Color
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.UUID

// Os mesmos ritmos da versão Windows (main.js): econômico na tela, mínimo fora dela.
private const val PACE_SCREEN = """{"interval":33,"hidden":false,"hold":"step"}"""
private const val PACE_HIDDEN = """{"interval":90,"hidden":true,"hold":"step"}"""

// O protótipo só tinha o Ro Classic, com duas contas: elas viram o primeiro jogo, com o login mantido.
private const val FIRST_GAME_URL = "https://play.roclassicidle.com.br/"

/** Continua "visível" para o Chromium com a tela apagada; se não, ele pararia o jogo. */
private class GameView(context: Context) : WebView(context) {
    override fun onWindowVisibilityChanged(visibility: Int) = super.onWindowVisibilityChanged(View.VISIBLE)
    override fun onVisibilityChanged(changedView: View, visibility: Int) = super.onVisibilityChanged(changedView, View.VISIBLE)
}

class Game(val id: String, var name: String, val url: String, var autoName: Boolean) {
    var icon: String? = null
    val accounts = mutableListOf<Account>()
}

/** `profile`: o perfil do WebView, com login e progresso. Uma conta importada ganha um novo. */
class Account(val id: String, var name: String, val game: Game, val profile: String = "conta-$id") {
    var view: WebView? = null
    var error: String? = null
    val frames = mutableListOf<JavaScriptReplyProxy>()
    var pace = PACE_HIDDEN

    // Sinais de vida desde a última linha do relatório
    var ticks = 0
    var longestGap = 0L
    var lastTick = 0L
}

/**
 * Soma os jogos importados aos que já existem, como mergeData em backup.js: a mesma conta é substituída pela
 * do arquivo, e o mesmo jogo (pelo id ou pelo link) não se repete. Devolve as contas que saíram.
 */
fun mergeGames(games: MutableList<Game>, incoming: List<ImportedGame>, profiles: Map<String, String>): List<Account> {
    val replaced = mutableListOf<Account>()
    val address = { url: String -> url.trimEnd('/') }
    for (new in incoming) {
        val ids = new.accounts.map { it.id }.toSet()
        for (game in games) {
            val same = game.accounts.filter { it.id in ids }
            replaced += same
            game.accounts -= same.toSet()
        }
        val game = games.find { it.id == new.id } ?: games.find { address(it.url) == address(new.url) }
            ?: Game(new.id, new.name, new.url, false).also { it.icon = new.icon; games += it }
        new.accounts.forEach { game.accounts += Account(it.id, it.name, game, profiles.getValue(it.id)) }
    }
    return replaced
}

/** Jogos e contas. As ligadas vivem no processo, não na tela, para continuar com o app fechado. Só na thread principal. */
@SuppressLint("StaticFieldLeak") // a tela sai daqui em onStop; os jogos precisam viver fora dela
object Games {
    val games = mutableListOf<Game>()
    var selected: Account? = null
        private set
    var onChange: () -> Unit = {}
    private var screen: Activity? = null
    private lateinit var app: Context
    private lateinit var prefs: SharedPreferences
    private lateinit var script: String
    private val offscreen by lazy { Offscreen(app) }

    val missingFeature: Boolean
        get() = listOf(
            WebViewFeature.MULTI_PROFILE, WebViewFeature.DOCUMENT_START_SCRIPT, WebViewFeature.WEB_MESSAGE_LISTENER,
        ).any { !WebViewFeature.isFeatureSupported(it) }

    val accounts get() = games.flatMap { it.accounts }
    val running get() = accounts.filter { it.view != null }

    fun init(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        prefs = app.getSharedPreferences("contas", Context.MODE_PRIVATE)
        fun asset(name: String) = app.assets.open(name).bufferedReader().use { it.readText() }
        script = asset("bridge.js").replace("/* GAME_PRELOAD */", asset("game-preload.js"))
        Importer.cleanUp(app, prefs.getStringSet("importando", emptySet()).orEmpty())
        prefs.edit().remove("importando").apply()
        load()
    }

    private fun load() {
        val saved = prefs.getString("dados", null)
        if (saved == null) {
            val game = Game("ro-classic", "Ro Classic", FIRST_GAME_URL, true)
            game.accounts += Account("1", "Conta 1", game)
            game.accounts += Account("2", "Conta 2", game)
            games += game
            selected = game.accounts.find { it.id == prefs.getInt("selected", 1).toString() }
            save()
            return
        }
        val data = JSONObject(saved)
        val list = data.getJSONArray("games")
        for (i in 0 until list.length()) {
            val g = list.getJSONObject(i)
            val game = Game(g.getString("id"), g.getString("name"), g.getString("url"), g.optBoolean("autoName"))
            game.icon = g.optString("icon").ifEmpty { null }
            val accounts = g.getJSONArray("accounts")
            for (j in 0 until accounts.length()) {
                val a = accounts.getJSONObject(j)
                val id = a.getString("id")
                game.accounts += Account(id, a.getString("name"), game, a.optString("profile").ifEmpty { "conta-$id" })
            }
            games += game
        }
        selected = find(data.optString("selected"))
        deletePendingProfiles()
    }

    private fun save() {
        val list = JSONArray()
        for (game in games) {
            val accounts = JSONArray()
            game.accounts.forEach { accounts.put(JSONObject().put("id", it.id).put("name", it.name).put("profile", it.profile)) }
            list.put(
                JSONObject().put("id", game.id).put("name", game.name).put("url", game.url)
                    .put("autoName", game.autoName).put("icon", game.icon ?: "").put("accounts", accounts),
            )
        }
        val data = JSONObject().put("games", list).put("selected", selected?.id ?: "")
        prefs.edit()
            .putString("dados", data.toString())
            .putStringSet("open", running.map { it.id }.toSet())
            .apply()
    }

    fun find(id: String) = accounts.find { it.id == id }

    /** Religa o que estava ligado, se o Android tiver fechado o app. */
    fun restore() {
        val open = prefs.getStringSet("open", emptySet()).orEmpty()
        accounts.filter { it.view == null && it.id in open }.forEach(::start)
    }

    /** A tela do app apareceu (a Activity) ou sumiu (null). */
    fun setScreen(activity: Activity?) {
        if (activity !== screen) closePopups()
        screen = activity
        accounts.forEach { (it.view?.context as? MutableContextWrapper)?.baseContext = activity ?: app }
        updatePace()
    }

    /** A tela do app foi destruída: os jogos que estavam nela vão para a janela invisível. */
    fun leave(container: ViewGroup) = running.forEach { if (it.view!!.parent === container) offscreen.hold(it.view!!) }

    fun select(account: Account) {
        selected = account
        if (account.view == null) start(account)
        changed()
    }

    fun stop(account: Account) {
        close(account)
        changed()
    }

    fun stopAll() {
        accounts.forEach(::close)
        changed()
    }

    fun reload(account: Account) {
        account.error = null
        val view = account.view
        if (view == null) start(account) else if (view.url == null) view.loadUrl(account.game.url) else view.reload()
        changed()
    }

    fun home(account: Account) {
        account.error = null
        account.view?.loadUrl(account.game.url)
        changed()
    }

    /** Aceita o link como a versão Windows: sem "https://" também vale. Devolve o erro, se houver. */
    fun addGame(url: String, name: String): String? {
        val text = url.trim()
        val parsed = Uri.parse(if (Regex("^[a-z][a-z\\d+.-]*://", RegexOption.IGNORE_CASE).containsMatchIn(text)) text else "https://$text")
        if (parsed.scheme?.lowercase() !in setOf("http", "https")) return "Use um link http ou https."
        val host = parsed.host
        if (host.isNullOrEmpty() || text.contains(' ')) return "Esse link não parece válido."
        val custom = name.trim().take(60)
        val game = Game(UUID.randomUUID().toString(), custom.ifEmpty { host }, parsed.toString(), custom.isEmpty())
        games += game
        addAccount(game)
        return null
    }

    fun addAccount(game: Game) {
        val names = game.accounts.map { it.name }.toSet()
        var n = 1
        while ("Conta $n" in names) n++
        val account = Account(UUID.randomUUID().toString(), "Conta $n", game)
        game.accounts += account
        select(account)
    }

    fun rename(id: String, name: String) {
        val clean = name.trim().take(60)
        if (clean.isEmpty()) return
        games.find { it.id == id }?.let { it.name = clean; it.autoName = false }
        find(id)?.name = clean
        changed()
    }

    fun removeAccount(account: Account) {
        close(account)
        account.game.accounts -= account
        if (selected === account) selected = account.game.accounts.firstOrNull() ?: accounts.firstOrNull()?.takeIf { it.view != null }
        deleteProfile(account.profile)
        changed()
    }

    fun removeGame(game: Game) {
        game.accounts.toList().forEach(::removeAccount)
        games -= game
        changed()
    }

    /** Perfil que só passa a valer em `import`: até lá, está na fila para ser apagado. */
    fun discardLater(profile: String) = prefs.edit()
        .putStringSet("apagar", prefs.getStringSet("apagar", emptySet()).orEmpty() + profile).apply()

    /** Pasta de um perfil que ainda não vale, para o caso de o WebView esquecer dele se o app fechar. */
    fun markUnfinished(folder: String) = prefs.edit()
        .putStringSet("importando", prefs.getStringSet("importando", emptySet()).orEmpty() + folder).apply()

    /** Troca e soma as contas de uma vez, quando os perfis novos já estão prontos. */
    fun import(incoming: List<ImportedGame>, profiles: Map<String, String>) {
        val before = selected?.id
        val replaced = mergeGames(games, incoming, profiles)
        replaced.forEach(::close)
        if (before != null) selected = find(before)
        val discard = prefs.getStringSet("apagar", emptySet()).orEmpty() - profiles.values.toSet() + replaced.map { it.profile }
        prefs.edit().putStringSet("apagar", discard).remove("importando").apply()
        changed()
        deletePendingProfiles()
    }

    /** O perfil guarda login e progresso. Com um jogo recém-fechado, o Android pode ainda não deixar apagar. */
    @SuppressLint("RequiresFeature")
    private fun deleteProfile(name: String) {
        val pending = prefs.getStringSet("apagar", emptySet()).orEmpty() + name
        prefs.edit().putStringSet("apagar", pending).apply()
        deletePendingProfiles()
    }

    @SuppressLint("RequiresFeature")
    private fun deletePendingProfiles() {
        if (missingFeature) return
        val store = ProfileStore.getInstance()
        val left = prefs.getStringSet("apagar", emptySet()).orEmpty().filterNot { name ->
            try {
                store.deleteProfile(name)
                true
            } catch (_: Exception) {
                store.getProfile(name) == null // ainda em uso: tenta de novo na próxima abertura
            }
        }
        prefs.edit().putStringSet("apagar", left.toSet()).apply()
    }

    private fun changed() {
        save()
        updatePace()
        onChange()
    }

    private fun close(account: Account) {
        account.view?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
        account.view = null
        account.error = null
        account.frames.clear()
    }

    @SuppressLint("RequiresFeature") // só há quadros se o recurso existir
    private fun updatePace() {
        for (account in running) {
            val onScreen = screen != null && account === selected
            account.pace = if (onScreen) PACE_SCREEN else PACE_HIDDEN
            account.frames.forEach { it.postMessage(account.pace) }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) WebViewCompat.setAudioMuted(account.view!!, !onScreen)
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature") // missingFeature já conferiu
    private fun start(account: Account) {
        if (missingFeature) return
        val view = GameView(MutableContextWrapper(screen ?: app))
        // Antes de qualquer outro uso: cada conta tem seus próprios cookies e dados.
        WebViewCompat.setProfile(view, account.profile)
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        allowPopups(view)
        view.setBackgroundColor(0xFF0C0E18.toInt())
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        WebViewCompat.addWebMessageListener(view, "idlefoxApp", setOf("*")) { _, message, _, isMainFrame, reply ->
            if (message.data == "tick" && isMainFrame) tick(account)
            if (message.data == "pace") {
                if (isMainFrame) account.frames.clear()
                account.frames += reply
                reply.postMessage(account.pace)
            }
        }
        WebViewCompat.addDocumentStartJavaScript(view, script, setOf("*"))
        view.webViewClient = object : WebViewClient() {
            // Links que abririam outros apps ficam de fora.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.url.scheme !in setOf("http", "https")

            // O nome vem do título, como no PC, mas só de uma página que abriu: não da página de erro.
            override fun onPageFinished(view: WebView, url: String?) {
                val game = account.game
                val title = view.title
                if (!game.autoName || account.error != null || account.view !== view || title.isNullOrBlank()) return
                if (title.startsWith("http") || url?.contains(title) == true) return
                game.name = title.take(60)
                game.autoName = false
                changed()
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame || account.view !== view) return
                account.error = "Não foi possível abrir o jogo. Confira a internet e tente de novo."
                onChange()
            }

            override fun onRenderProcessGone(gone: WebView, detail: RenderProcessGoneDetail): Boolean {
                // Várias contas podem dividir o processo: cada uma recebe seu aviso.
                if (account.view !== gone) return true
                Report.event(app, "${account.name}: ${if (detail.didCrash()) "o jogo travou" else "fechada pelo Android por falta de memória"}")
                close(account)
                start(account)
                onChange()
                return true
            }
        }
        view.webChromeClient = GameChrome(account)
        account.view = view
        account.error = null
        account.ticks = 0
        account.longestGap = 0
        account.lastTick = SystemClock.elapsedRealtime()
        if (screen == null) offscreen.hold(view)
        view.loadUrl(account.game.url)
        updatePace()
    }

    /** Ícone do jogo, como no PC, e as caixas de aviso, confirmação e digitação dos jogos. */
    private val popups = mutableListOf<Dialog>()

    private fun closePopups() = popups.toList().forEach { it.dismiss() }

    /**
     * Como no PC: o jogo pode abrir janelas (o login do Google, por exemplo) e usar cookies de outros sites
     * dentro dele. Sem isso, logins que dependem de janela ou de outro site perdem a sessão no caminho.
     */
    private fun allowPopups(view: WebView) {
        view.settings.setSupportMultipleWindows(true)
        view.settings.javaScriptCanOpenWindowsAutomatically = true
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true)
    }

    /** Janela aberta pelo jogo, por cima dele, com o mesmo perfil (os mesmos cookies) da conta. */
    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature") // missingFeature já conferiu
    private fun openPopup(activity: Activity, account: Account, resultMsg: Message) {
        val popup = WebView(activity)
        WebViewCompat.setProfile(popup, account.profile)
        popup.settings.javaScriptEnabled = true
        popup.settings.domStorageEnabled = true
        allowPopups(popup)

        val dp = { v: Float -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, activity.resources.displayMetrics).toInt() }
        val title = TextView(activity).apply {
            text = account.game.name
            setTextColor(0xFFE8E9F3.toInt())
            textSize = 16f
            isSingleLine = true
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16f), 0, dp(8f), 0)
        }
        val close = TextView(activity).apply {
            text = "Fechar"
            setTextColor(0xFFF5873A.toInt())
            textSize = 16f
            gravity = Gravity.CENTER
            setPadding(dp(16f), 0, dp(16f), 0)
        }
        val bar = LinearLayout(activity).apply {
            setBackgroundColor(0xFF1A1C2E.toInt())
            addView(title, LinearLayout.LayoutParams(0, dp(52f), 1f))
            addView(close, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(52f)))
        }
        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFF0C0E18.toInt())
            addView(bar)
            addView(popup, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
            setOnApplyWindowInsetsListener { v, insets -> padForBars(v, insets) }
        }

        val dialog = Dialog(activity, android.R.style.Theme_Material_NoActionBar)
        dialog.setContentView(root)
        dialog.window?.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(Color.TRANSPARENT))
        dialog.setOnDismissListener {
            popups -= dialog
            popup.destroy()
        }
        close.setOnClickListener { dialog.dismiss() }

        popup.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.url.scheme !in setOf("http", "https")

            override fun onPageFinished(view: WebView, url: String?) {
                title.text = view.title?.takeUnless { it.isBlank() || it.startsWith("http") } ?: account.game.name
            }

            // A janela travou ou o Android a fechou: só ela some, o jogo continua.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                dialog.dismiss()
                return true
            }
        }
        popup.webChromeClient = object : WebChromeClient() {
            // A página fechou a janela (o login terminou, por exemplo).
            override fun onCloseWindow(window: WebView) = dialog.dismiss()
        }

        popups += dialog
        dialog.show()
        (resultMsg.obj as WebView.WebViewTransport).webView = popup
        resultMsg.sendToTarget()
    }

    @Suppress("DEPRECATION") // Android 10 só tem a forma antiga
    private fun padForBars(view: View, insets: WindowInsets): WindowInsets {
        if (Build.VERSION.SDK_INT >= 30) {
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            view.setPadding(i.left, i.top, i.right, i.bottom)
            return WindowInsets.CONSUMED
        }
        view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
        return insets.consumeSystemWindowInsets()
    }

    private class GameChrome(val account: Account) : WebChromeClient() {
        // Só com o app aberto e esta conta na tela; se não, o jogo recebe "janela bloqueada".
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val activity = screen
            if (activity == null || activity.isFinishing || selected !== account) return false
            openPopup(activity, account, resultMsg)
            return true
        }

        override fun onReceivedIcon(view: WebView, icon: Bitmap) {
            val game = account.game
            val out = ByteArrayOutputStream()
            Bitmap.createScaledBitmap(icon, 64, 64, true).compress(Bitmap.CompressFormat.PNG, 100, out)
            val data = "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            if (game.icon == data) return
            game.icon = data
            changed()
        }

        override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult) =
            dialog(result) { setMessage(message).setPositiveButton("OK") { _, _ -> result.confirm() } }

        override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult) = dialog(result) {
            setMessage(message)
                .setPositiveButton("OK") { _, _ -> result.confirm() }
                .setNegativeButton("Cancelar") { _, _ -> result.cancel() }
        }

        override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean {
            val activity = screen
            if (activity == null) {
                result.cancel()
                return true
            }
            val input = EditText(activity).apply { setText(defaultValue ?: ""); setSingleLine() }
            return dialog(result) {
                setMessage(message).setView(input)
                    .setPositiveButton("OK") { _, _ -> result.confirm(input.text.toString()) }
                    .setNegativeButton("Cancelar") { _, _ -> result.cancel() }
            }
        }

        /** Só com o app aberto e esta conta na tela; se não, o pedido é recusado, como um "Cancelar". */
        private fun dialog(result: JsResult, build: AlertDialog.Builder.() -> AlertDialog.Builder): Boolean {
            val activity = screen
            if (activity == null || activity.isFinishing || selected !== account) {
                result.cancel()
                return true
            }
            AlertDialog.Builder(activity, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle(account.game.name)
                .build()
                .setOnCancelListener { result.cancel() }
                .show()
            return true
        }
    }

    private fun tick(account: Account) {
        val now = SystemClock.elapsedRealtime()
        account.longestGap = maxOf(account.longestGap, now - account.lastTick)
        account.lastTick = now
        account.ticks++
    }
}
