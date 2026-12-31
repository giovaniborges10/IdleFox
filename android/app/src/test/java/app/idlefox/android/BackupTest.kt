package app.idlefox.android

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.IntBuffer
import java.time.Instant

class BackupTest {
    @get:Rule
    val temp = TemporaryFolder()

    // Gerado pelo backup.js da versão Windows: veja make-fixture.js.
    private val example get() = File(javaClass.getResource("/exemplo.idlefox")!!.toURI())
    private val memory = ByteBuffer.allocateDirect(Backup.SCRYPT_MEMORY)

    private fun read(file: File, password: String) = Backup.read(file, password, File(temp.root, "contas"), memory)

    @Test
    fun `le o arquivo exportado no Windows`() {
        assertTrue(Backup.isBackup(example))
        val data = read(example, "senha ção 1") // ① vira 1 com NFKC, como no PC
        assertEquals(1, data.skipped)
        val game = data.games.single()
        assertEquals("Jogo Um", game.name)
        assertEquals("https://um.example/", game.url)
        assertEquals("data:image/png;base64,AA==", game.icon)
        assertEquals(listOf("a1" to "Principal", "a2" to "Reserva"), game.accounts.map { it.id to it.name })

        val files = File(temp.root, "contas")
        assertEquals("progresso da principal", File(files, "a1/Local Storage/leveldb/000003.log").readText())
        assertEquals("cookies da principal", File(files, "a1/Network/Cookies").readText())
        assertFalse(File(files, "a1/Cache").exists())
        assertEquals(0, File(files, "a2/Local Storage/leveldb/vazio.log").length())
        val large = File(files, "a2/IndexedDB/https_um.example_0.indexeddb.leveldb/grande.ldb").readBytes()
        assertArrayEquals(ByteArray(300_001) { "idlefox"[it % 7].code.toByte() }, large)
    }

    @Test
    fun `recusa senha errada sem extrair nada`() {
        assertThrows(WrongPasswordException::class.java) { read(example, "outra") }
        assertFalse(File(temp.root, "contas").exists())
    }

    @Test
    fun `recusa arquivo alterado sem extrair nada`() {
        val bytes = example.readBytes()
        bytes[bytes.size / 2] = (bytes[bytes.size / 2] + 1).toByte()
        val changed = temp.newFile().apply { writeBytes(bytes) }
        assertThrows(WrongPasswordException::class.java) { read(changed, "senha ção ①") }
        assertFalse(File(temp.root, "contas").exists())
    }

    @Test
    fun `reconhece arquivo que nao e backup`() {
        assertFalse(Backup.isBackup(temp.newFile().apply { writeText("PK".repeat(100)) }))
        assertFalse(Backup.isBackup(temp.newFile().apply { writeText("IDLEFOX1") }))
    }

    @Test
    fun `scrypt confere com a RFC 7914`() {
        val key = Scrypt.derive(ByteArray(0), ByteArray(0), 16, 1, 64, IntBuffer.allocate(32 * 16))
        assertEquals(
            "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906",
            key.joinToString("") { "%02x".format(it) },
        )
    }

    @Test
    fun `nao grava fora da pasta da conta`() {
        assertEquals("a/Local Storage/leveldb/1.log", Backup.safeEntryPath("contas/a/Local Storage/leveldb/1.log"))
        for (path in listOf(
            "contas/a/Local Storage/../../x", "contas/../Local Storage/x", "outra/a/Local Storage/x", "contas/a/Cache/x",
            "contas/a/Local Storage/c:x", "contas/a/Local Storage/a\\b", "contas/a/Local Storage//x", "contas/a", "/x",
        )) assertThrows(path, IOException::class.java) { Backup.safeEntryPath(path) }
    }

    @Test
    fun `soma as contas e substitui as repetidas`() {
        val here = Game("aqui", "Um", "https://um.example", true)
        here.accounts += Account("1", "Conta 1", here)
        val other = Game("outro", "Outro", "https://outro.example/", false)
        val old = Account("a2", "Antiga", other)
        other.accounts += old
        val games = mutableListOf(here, other)
        val incoming = Backup.parseData(
            JSONObject(
                """{"games":[
                {"id":"pc","name":"Um","url":"https://um.example/","accounts":[{"id":"a1","name":"A"},{"id":"a2","name":"B"},{"id":"a2"},{"id":"../x"}]},
                {"id":"novo","name":" ","url":"http://novo.example/","icon":"javascript:x","accounts":[{"id":"a3"}]},
                {"id":"ruim","url":"file:///x","accounts":[]}]}""",
            ),
        )
        val replaced = mergeGames(games, incoming.games, mapOf("a1" to "p1", "a2" to "p2", "a3" to "p3"))

        assertEquals(listOf(old), replaced)
        assertEquals(listOf("aqui", "outro", "novo"), games.map { it.id })
        assertEquals(listOf("1" to "conta-1", "a1" to "p1", "a2" to "p2"), here.accounts.map { it.id to it.profile })
        assertTrue(other.accounts.isEmpty())
        assertEquals("Jogo", games[2].name)
        assertEquals(null, games[2].icon)
        assertEquals("Conta", games[2].accounts.single().name)
        assertTrue(games.flatMap { it.accounts }.all { it.view == null })
    }

    @Test
    fun `converte cookies do Chromium`() {
        val expires = 13_444_473_600_000_000 // 13/01/2027
        val shared = ImportedCookie(".um.example", "s", "a=b", "/", expires, secure = true, httpOnly = true, sameSite = 0)
        assertEquals("https://um.example/", shared.url)
        assertEquals("s=a=b; Path=/; Domain=.um.example; Expires=${shared.header.substringAfter("Expires=").substringBefore(';')}; Secure; HttpOnly; SameSite=None", shared.header)
        assertTrue(shared.header, "15 Jan 2027 08:00:00 GMT" in shared.header)
        assertTrue(shared.expired(Instant.parse("2027-01-16T00:00:00Z")))
        assertFalse(shared.expired(Instant.parse("2027-01-14T00:00:00Z")))
        val session = ImportedCookie("um.example", "t", "", "/x", null, secure = false, httpOnly = false, sameSite = -1)
        assertEquals("http://um.example/x", session.url)
        assertEquals("t=; Path=/x", session.header)
    }
}
