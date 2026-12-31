package app.idlefox.android

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.IntBuffer
import java.security.MessageDigest
import java.text.Normalizer
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.zip.GZIPInputStream
import javax.crypto.Cipher
import javax.crypto.CipherInputStream
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

// Leitura do arquivo .idlefox exportado pela versão Windows. O formato está em backup.js:
// "IDLEFOX1" | sal (16) | iv (12) | AES-256-GCM(gzip(itens)) | autenticação (16)
// Item: tamanho do cabeçalho (u32) | cabeçalho JSON { path, size } | conteúdo
// Nada daqui usa o Android, para poder ser testado no computador (src/test).

private val MAGIC = "IDLEFOX1".toByteArray()
private const val SALT = 16
private const val IV = 12
private const val TAG = 16
private const val DATA_ENTRY = "dados.json"
private const val MAX_DATA = 64 * 1024 * 1024
private val HEADER = MAGIC.size + SALT + IV
private val ID = Regex("[a-z0-9-]{1,80}")

/** Pastas de armazenamento com o mesmo nome e formato no Electron e no WebView. */
val STORAGE_DIRS = listOf("Local Storage", "IndexedDB", "File System", "databases", "WebStorage")
const val COOKIES_FILE = "Network/Cookies"

class ImportedAccount(val id: String, val name: String)
class ImportedGame(val id: String, val name: String, val url: String, val icon: String?, val accounts: List<ImportedAccount>)

/** `skipped`: contas de jogos em pasta do PC, que não existem no celular. */
class ImportedData(val games: List<ImportedGame>, val skipped: Int)

/** Senha errada e arquivo alterado são indistinguíveis: nos dois casos a autenticação não confere. */
class WrongPasswordException : Exception()

object Backup {
    const val SCRYPT_N = 1 shl 17
    private const val SCRYPT_R = 8
    const val SCRYPT_MEMORY = 128 * SCRYPT_R * SCRYPT_N

    fun isBackup(file: File): Boolean {
        if (file.length() <= HEADER + TAG) return false
        val start = ByteArray(MAGIC.size)
        RandomAccessFile(file, "r").use { it.readFully(start) }
        return start.contentEquals(MAGIC)
    }

    /**
     * Confere a senha e a integridade do arquivo inteiro e só então extrai os arquivos das contas em
     * `staging/<id da conta>/`. `memory` é a área de trabalho do scrypt, com SCRYPT_MEMORY bytes.
     */
    fun read(file: File, password: String, staging: File, memory: ByteBuffer): ImportedData {
        val salt = ByteArray(SALT)
        val iv = ByteArray(IV)
        val tag = ByteArray(TAG)
        RandomAccessFile(file, "r").use {
            it.seek(MAGIC.size.toLong())
            it.readFully(salt)
            it.readFully(iv)
            it.seek(file.length() - TAG)
            it.readFully(tag)
        }
        val secret = Normalizer.normalize(password, Normalizer.Form.NFKC).toByteArray()
        val key = Scrypt.derive(secret, salt, SCRYPT_N, SCRYPT_R, 32, memory.order(ByteOrder.nativeOrder()).asIntBuffer())
        val size = file.length() - HEADER - TAG

        // O AES-GCM do Android guarda tudo na memória até o fim, e o arquivo pode ter centenas de MB:
        // aqui as duas partes dele, a autenticação e o AES-CTR, são feitas em fluxo.
        val expected = body(file, size).use { gcmTag(key, iv, it) }
        if (!MessageDigest.isEqual(expected, tag)) throw WrongPasswordException()
        return CipherInputStream(body(file, size), ctr(key, iv, 2)).use { extract(GZIPInputStream(it, 1 shl 16), staging) }
    }

    private fun body(file: File, size: Long): InputStream {
        val input = file.inputStream()
        input.channel.position(HEADER.toLong())
        return LimitedInputStream(input, size)
    }

    private fun ctr(key: ByteArray, iv: ByteArray, counter: Int): Cipher {
        val start = ByteBuffer.allocate(16).put(iv).putInt(counter).array()
        return Cipher.getInstance("AES/CTR/NoPadding").apply { init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(start)) }
    }

    private fun gcmTag(key: ByteArray, iv: ByteArray, input: InputStream): ByteArray {
        val hash = Ghash(ctr(key, ByteArray(IV), 0).doFinal(ByteArray(16)))
        val buffer = ByteArray(1 shl 16)
        var total = 0L
        while (true) {
            val n = input.readFully(buffer)
            total += n
            buffer.fill(0, n) // só o último pedaço pode não ser múltiplo de 16
            for (i in 0 until n step 16) hash.block(buffer, i)
            if (n < buffer.size) break
        }
        hash.block(ByteBuffer.allocate(16).putLong(0).putLong(total * 8).array(), 0)
        val mask = ctr(key, iv, 1).doFinal(ByteArray(16))
        val result = hash.result()
        return ByteArray(16) { (result[it].toInt() xor mask[it].toInt()).toByte() }
    }

    private fun extract(input: InputStream, staging: File): ImportedData {
        var data: ImportedData? = null
        val lengthBytes = ByteArray(4)
        val buffer = ByteArray(1 shl 16)
        while (true) {
            val n = input.readFully(lengthBytes)
            if (n == 0) break
            if (n < 4) throw IOException("arquivo incompleto")
            val length = ByteBuffer.wrap(lengthBytes).int
            if (length !in 1..65_536) throw IOException("cabeçalho inválido")
            val entry = JSONObject(String(input.take(length)))
            val name = entry.getString("path")
            var left = entry.getLong("size")
            if (left < 0) throw IOException("cabeçalho inválido")
            if (name == DATA_ENTRY) {
                if (left > MAX_DATA) throw IOException("cabeçalho inválido")
                data = parseData(JSONObject(String(input.take(left.toInt()))))
                continue
            }
            val target = File(staging, safeEntryPath(name))
            target.parentFile!!.mkdirs()
            target.outputStream().use { out ->
                while (left > 0) {
                    val read = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
                    if (read < 0) throw IOException("arquivo incompleto")
                    out.write(buffer, 0, read)
                    left -= read
                }
            }
        }
        return data ?: throw IOException("arquivo incompleto")
    }

    /** Nada do arquivo pode ser gravado fora da pasta da própria conta. */
    fun safeEntryPath(name: String): String {
        val parts = name.split('/')
        val rest = parts.drop(2)
        val relative = rest.joinToString("/")
        val known = rest.firstOrNull() in STORAGE_DIRS || relative == COOKIES_FILE || relative == "$COOKIES_FILE-journal"
        val valid = parts[0] == "contas" && parts.size > 2 && ID.matches(parts[1]) && known &&
            rest.all { part -> part.isNotEmpty() && part != "." && part != ".." && part.none { it == '\\' || it == ':' || it == '\u0000' } }
        if (!valid) throw IOException("caminho inválido no arquivo")
        return "${parts[1]}/$relative"
    }

    /** Copia só os campos conhecidos: o arquivo pode ter vindo de outra pessoa. */
    fun parseData(data: JSONObject): ImportedData {
        var skipped = 0
        val seen = mutableSetOf<String>()
        val games = data.optJSONArray("games").objects().mapNotNull { g ->
            val id = g.text("id")?.takeIf(ID::matches) ?: return@mapNotNull null
            val accounts = g.optJSONArray("accounts").objects().mapNotNull { a ->
                a.text("id")?.takeIf { ID.matches(it) && seen.add(it) }?.let { ImportedAccount(it, a.name("Conta")) }
            }
            val url = g.text("url")?.takeIf { Regex("https?://.+").matches(it) }
            if (url == null) {
                skipped += accounts.size
                return@mapNotNull null
            }
            ImportedGame(id, g.name("Jogo"), url, g.text("icon")?.takeIf { it.startsWith("data:image/") }, accounts)
        }
        return ImportedData(games, skipped)
    }

    private fun JSONArray?.objects() = if (this == null) emptyList() else (0 until length()).mapNotNull(::optJSONObject)
    private fun JSONObject.text(key: String) = opt(key) as? String
    private fun JSONObject.name(fallback: String) = text("name")?.takeIf(String::isNotBlank)?.take(60) ?: fallback
}

/** Uma linha da tabela de cookies do Chromium. */
class ImportedCookie(
    private val host: String,
    private val name: String,
    private val value: String,
    private val path: String,
    /** Microssegundos desde 1601, ou null se vale só para a sessão. */
    private val expires: Long?,
    private val secure: Boolean,
    private val httpOnly: Boolean,
    private val sameSite: Int,
) {
    private val expiresAt get() = expires?.let { Instant.ofEpochMilli(it / 1000 - 11_644_473_600_000) }

    fun expired(now: Instant) = expiresAt?.isBefore(now) == true

    val url get() = "${if (secure) "https" else "http"}://${host.removePrefix(".")}$path"

    /** No formato do cabeçalho Set-Cookie, que é o que o CookieManager aceita. */
    val header get() = buildString {
        append(name).append('=').append(value).append("; Path=").append(path)
        if (host.startsWith(".")) append("; Domain=").append(host) // sem ponto, vale só para o próprio endereço
        expiresAt?.let { append("; Expires=").append(DateTimeFormatter.RFC_1123_DATE_TIME.format(it.atOffset(ZoneOffset.UTC))) }
        if (secure) append("; Secure")
        if (httpOnly) append("; HttpOnly")
        when (sameSite) {
            0 -> if (secure) append("; SameSite=None")
            1 -> append("; SameSite=Lax")
            2 -> append("; SameSite=Strict")
        }
    }
}

private class LimitedInputStream(private val input: InputStream, private var left: Long) : InputStream() {
    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) < 1) -1 else one[0].toInt() and 0xFF
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        if (len == 0) return 0
        if (left == 0L) return -1
        val n = input.read(b, off, minOf(len.toLong(), left).toInt())
        if (n > 0) left -= n
        return n
    }

    override fun close() = input.close()
}

/** Enche o que der; menos que o tamanho só no fim do arquivo. */
private fun InputStream.readFully(buffer: ByteArray): Int {
    var n = 0
    while (n < buffer.size) {
        val read = read(buffer, n, buffer.size - n)
        if (read < 0) break
        n += read
    }
    return n
}

private fun InputStream.take(size: Int) = ByteArray(size).also { if (readFully(it) < size) throw IOException("arquivo incompleto") }

/** GHASH do AES-GCM (NIST SP 800-38D), com tabela de 8 bits. */
private class Ghash(h: ByteArray) {
    private val high = LongArray(256)
    private val low = LongArray(256)
    private val reduce = LongArray(256)
    private var y1 = 0L
    private var y0 = 0L

    init {
        val start = ByteBuffer.wrap(h)
        high[128] = start.long
        low[128] = start.long
        var i = 64
        while (i > 0) { // multiplica por x a cada passo
            val h1 = high[i * 2]
            val h0 = low[i * 2]
            low[i] = (h0 ushr 1) or (h1 shl 63)
            high[i] = (h1 ushr 1) xor (if (h0 and 1L != 0L) R else 0)
            i = i shr 1
        }
        i = 2
        while (i < 256) {
            for (j in 1 until i) {
                high[i + j] = high[i] xor high[j]
                low[i + j] = low[i] xor low[j]
            }
            i = i shl 1
        }
        for (b in 0 until 256) {
            var v = b.toLong()
            var r = 0L
            // Cada bit que sai pela direita volta como R, deslocado pelos passos que faltam.
            for (k in 0 until 8) if ((v ushr k) and 1L != 0L) r = r xor (R ushr (7 - k))
            reduce[b] = r
        }
    }

    fun block(data: ByteArray, offset: Int) {
        val x = ByteBuffer.wrap(data, offset, 16)
        y1 = y1 xor x.long
        y0 = y0 xor x.long
        var z1 = 0L
        var z0 = 0L
        for (i in 0 until 16) {
            val word = if (i < 8) y0 else y1
            val b = (word ushr (8 * (i and 7))).toInt() and 0xFF
            val out = z0.toInt() and 0xFF
            z0 = (z0 ushr 8) or (z1 shl 56)
            z1 = (z1 ushr 8) xor reduce[out]
            z1 = z1 xor high[b]
            z0 = z0 xor low[b]
        }
        y1 = z1
        y0 = z0
    }

    fun result(): ByteArray = ByteBuffer.allocate(16).putLong(y1).putLong(y0).array()

    private companion object {
        const val R = 0xE1L shl 56
    }
}

/** scrypt (RFC 7914) com p = 1. O Android não oferece um pronto em todas as versões aceitas pelo app. */
object Scrypt {
    /** `v` precisa de 32 * r * n inteiros. Fica por conta de quem chama: são 128 MB com os valores do backup. */
    fun derive(password: ByteArray, salt: ByteArray, n: Int, r: Int, size: Int, v: IntBuffer): ByteArray {
        val words = 32 * r
        val block = ByteBuffer.wrap(pbkdf2(password, salt, words * 4)).order(ByteOrder.LITTLE_ENDIAN)
        var x = IntArray(words) { block.getInt(it * 4) }
        var y = IntArray(words)
        val row = IntArray(words)
        for (i in 0 until n) {
            v.position(i * words)
            v.put(x)
            mix(x, y, r)
            x = y.also { y = x }
        }
        for (i in 0 until n) {
            v.position((x[words - 16] and (n - 1)) * words)
            v.get(row)
            for (k in 0 until words) x[k] = x[k] xor row[k]
            mix(x, y, r)
            x = y.also { y = x }
        }
        for (k in 0 until words) block.putInt(k * 4, x[k])
        return pbkdf2(password, block.array(), size)
    }

    /** PBKDF2-HMAC-SHA256 com uma volta só, como o scrypt usa. */
    private fun pbkdf2(password: ByteArray, salt: ByteArray, size: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(if (password.isEmpty()) ByteArray(1) else password, "HmacSHA256")) // chave vazia equivale a zeros
        val out = ByteBuffer.allocate((size + 31) / 32 * 32)
        for (i in 1..out.capacity() / 32) {
            mac.update(salt)
            mac.update(ByteBuffer.allocate(4).putInt(i).array())
            out.put(mac.doFinal())
        }
        return out.array().copyOf(size)
    }

    private fun mix(input: IntArray, output: IntArray, r: Int) {
        val x = input.copyOfRange((2 * r - 1) * 16, 2 * r * 16)
        for (i in 0 until 2 * r) {
            for (k in 0 until 16) x[k] = x[k] xor input[i * 16 + k]
            salsa(x)
            x.copyInto(output, (i / 2 + (i and 1) * r) * 16)
        }
    }

    private fun salsa(b: IntArray) {
        var x0 = b[0]; var x1 = b[1]; var x2 = b[2]; var x3 = b[3]
        var x4 = b[4]; var x5 = b[5]; var x6 = b[6]; var x7 = b[7]
        var x8 = b[8]; var x9 = b[9]; var x10 = b[10]; var x11 = b[11]
        var x12 = b[12]; var x13 = b[13]; var x14 = b[14]; var x15 = b[15]
        repeat(4) {
            x4 = x4 xor (x0 + x12).rotateLeft(7); x8 = x8 xor (x4 + x0).rotateLeft(9)
            x12 = x12 xor (x8 + x4).rotateLeft(13); x0 = x0 xor (x12 + x8).rotateLeft(18)
            x9 = x9 xor (x5 + x1).rotateLeft(7); x13 = x13 xor (x9 + x5).rotateLeft(9)
            x1 = x1 xor (x13 + x9).rotateLeft(13); x5 = x5 xor (x1 + x13).rotateLeft(18)
            x14 = x14 xor (x10 + x6).rotateLeft(7); x2 = x2 xor (x14 + x10).rotateLeft(9)
            x6 = x6 xor (x2 + x14).rotateLeft(13); x10 = x10 xor (x6 + x2).rotateLeft(18)
            x3 = x3 xor (x15 + x11).rotateLeft(7); x7 = x7 xor (x3 + x15).rotateLeft(9)
            x11 = x11 xor (x7 + x3).rotateLeft(13); x15 = x15 xor (x11 + x7).rotateLeft(18)
            x1 = x1 xor (x0 + x3).rotateLeft(7); x2 = x2 xor (x1 + x0).rotateLeft(9)
            x3 = x3 xor (x2 + x1).rotateLeft(13); x0 = x0 xor (x3 + x2).rotateLeft(18)
            x6 = x6 xor (x5 + x4).rotateLeft(7); x7 = x7 xor (x6 + x5).rotateLeft(9)
            x4 = x4 xor (x7 + x6).rotateLeft(13); x5 = x5 xor (x4 + x7).rotateLeft(18)
            x11 = x11 xor (x10 + x9).rotateLeft(7); x8 = x8 xor (x11 + x10).rotateLeft(9)
            x9 = x9 xor (x8 + x11).rotateLeft(13); x10 = x10 xor (x9 + x8).rotateLeft(18)
            x12 = x12 xor (x15 + x14).rotateLeft(7); x13 = x13 xor (x12 + x15).rotateLeft(9)
            x14 = x14 xor (x13 + x12).rotateLeft(13); x15 = x15 xor (x14 + x13).rotateLeft(18)
        }
        b[0] += x0; b[1] += x1; b[2] += x2; b[3] += x3
        b[4] += x4; b[5] += x5; b[6] += x6; b[7] += x7
        b[8] += x8; b[9] += x9; b[10] += x10; b[11] += x11
        b[12] += x12; b[13] += x13; b[14] += x14; b[15] += x15
    }
}
