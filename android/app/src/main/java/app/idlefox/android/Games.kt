package app.idlefox.android

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.content.SharedPreferences
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

private const val GAME_URL = "https://play.roclassicidle.com.br/"

// Os mesmos ritmos da versão Windows (main.js): econômico na tela, mínimo fora dela.
private const val PACE_SCREEN = """{"interval":33,"hidden":false,"hold":"step"}"""
private const val PACE_HIDDEN = """{"interval":90,"hidden":true,"hold":"step"}"""

/** Continua "visível" para o Chromium com a tela apagada; se não, ele pararia o jogo. */
private class GameView(context: Context) : WebView(context) {
    override fun onWindowVisibilityChanged(visibility: Int) = super.onWindowVisibilityChanged(View.VISIBLE)
    override fun onVisibilityChanged(changedView: View, visibility: Int) = super.onVisibilityChanged(changedView, View.VISIBLE)
}

class Account(val id: Int) {
    val name = "Conta $id"
    var view: WebView? = null
    val frames = mutableListOf<JavaScriptReplyProxy>()
    var pace = PACE_HIDDEN

    // Sinais de vida desde a última linha do relatório
    var ticks = 0
    var longestGap = 0L
    var lastTick = 0L
}

/** Contas ligadas. Vivem no processo, não na tela, para continuar com o app fechado. Só na thread principal. */
object Games {
    val accounts = listOf(Account(1), Account(2))
    var selected = accounts[0]
        private set
    var onChange: () -> Unit = {}
    private var screen: Context? = null
    private lateinit var app: Context
    private lateinit var prefs: SharedPreferences
    private lateinit var script: String
    private val offscreen by lazy { Offscreen(app) }

    val missingFeature: Boolean
        get() = listOf(
            WebViewFeature.MULTI_PROFILE, WebViewFeature.DOCUMENT_START_SCRIPT, WebViewFeature.WEB_MESSAGE_LISTENER,
        ).any { !WebViewFeature.isFeatureSupported(it) }

    fun init(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        prefs = app.getSharedPreferences("contas", Context.MODE_PRIVATE)
        fun asset(name: String) = app.assets.open(name).bufferedReader().use { it.readText() }
        script = asset("bridge.js").replace("/* GAME_PRELOAD */", asset("game-preload.js"))
        selected = accounts.find { it.id == prefs.getInt("selected", 1) } ?: accounts[0]
    }

    /** Religa o que estava ligado, se o Android tiver fechado o app. */
    fun restore() {
        val open = prefs.getStringSet("open", emptySet()).orEmpty()
        accounts.filter { it.view == null && it.id.toString() in open }.forEach(::start)
    }

    val running get() = accounts.filter { it.view != null }

    /** A tela do app apareceu (contexto dela) ou sumiu (null). */
    fun setScreen(context: Context?) {
        screen = context
        accounts.forEach { (it.view?.context as? MutableContextWrapper)?.baseContext = context ?: app }
        updatePace()
    }

    /** A tela do app foi destruída: os jogos que estavam nela vão para a janela invisível. */
    fun leave(container: ViewGroup) = running.forEach { if (it.view!!.parent === container) offscreen.hold(it.view!!) }

    fun select(account: Account) {
        selected = account
        if (account.view == null) start(account)
        save()
        updatePace()
        onChange()
    }

    fun stop(account: Account) {
        close(account)
        save()
        onChange()
    }

    fun stopAll() {
        accounts.forEach(::close)
        save()
        onChange()
    }

    private fun close(account: Account) {
        account.view?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
        account.view = null
        account.frames.clear()
    }

    private fun save() = prefs.edit()
        .putStringSet("open", running.map { it.id.toString() }.toSet())
        .putInt("selected", selected.id)
        .apply()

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
        val view = GameView(MutableContextWrapper(screen ?: app))
        // Antes de qualquer outro uso: cada conta tem seus próprios cookies e dados.
        WebViewCompat.setProfile(view, "conta-${account.id}")
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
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
        account.view = view
        account.ticks = 0
        account.longestGap = 0
        account.lastTick = SystemClock.elapsedRealtime()
        if (screen == null) offscreen.hold(view)
        view.loadUrl(GAME_URL)
        updatePace()
    }

    private fun tick(account: Account) {
        val now = SystemClock.elapsedRealtime()
        account.longestGap = maxOf(account.longestGap, now - account.lastTick)
        account.lastTick = now
        account.ticks++
    }
}
