package app.idlefox.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * A tela: a interface (assets/ui, a mesma aparência da versão Windows) numa página por cima e o
 * jogo da conta escolhida embaixo. Com o menu fechado, a página ocupa só a barra do topo.
 */
class MainActivity : Activity() {
    private lateinit var games: FrameLayout
    private lateinit var shell: WebView
    private lateinit var root: FrameLayout
    private var shellReply: JavaScriptReplyProxy? = null
    private var shellFull = true
    private val barHeight get() = (BAR_DP * resources.displayMetrics.density).toInt()

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Games.init(this)
        games = FrameLayout(this)
        shell = WebView(this)
        shell.setBackgroundColor(Color.TRANSPARENT)
        shell.settings.javaScriptEnabled = true
        shell.settings.domStorageEnabled = true
        shell.settings.allowFileAccess = false
        val assets = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        shell.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = assets.shouldInterceptRequest(request.url)
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            // O processo que desenha as páginas é dividido com os jogos: se ele cair, a tela é refeita.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view === shell && !isFinishing) recreate()
                return true
            }
        }
        WebViewCompat.addWebMessageListener(shell, "idlefoxShell", setOf(SHELL_ORIGIN)) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) message.data?.let { command(JSONObject(it), reply) }
        }
        shell.loadUrl("$SHELL_ORIGIN/assets/ui/index.html")

        root = FrameLayout(this).apply {
            addView(games, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply { topMargin = barHeight })
            addView(shell, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            setOnApplyWindowInsetsListener { view, insets -> applyInsets(view, insets) }
        }
        setContentView(root)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE) // a tela abre com o menu (shellFull)

        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
        }
        current = this
        Games.onChange = ::render
        render()
    }

    override fun onStart() {
        super.onStart()
        Games.setScreen(this)
    }

    override fun onResume() {
        super.onResume()
        sendState() // a liberação da bateria pode ter mudado nas configurações
    }

    override fun onStop() {
        if (current === this) Games.setScreen(null)
        super.onStop()
    }

    override fun onDestroy() {
        Games.leave(games)
        if (current === this) { // outra tela pode já ter assumido
            Games.onChange = {}
            current = null
        }
        shell.destroy()
        super.onDestroy()
    }

    @SuppressLint("GestureBackNavigation") // só para Android 12 ou anterior
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goBack()

    /** Com menu ou aviso aberto, quem decide é a interface; com o jogo na tela, ele volta uma página. */
    private fun goBack() {
        val view = Games.selected?.view
        when {
            shellFull -> post(JSONObject().put("type", "back"))
            view?.canGoBack() == true -> view.goBack()
            else -> moveTaskToBack(true)
        }
    }

    private fun command(message: JSONObject, reply: JavaScriptReplyProxy) {
        val id = message.optString("id")
        val account = Games.find(id)
        val game = Games.games.find { it.id == id }
        when (message.optString("cmd")) {
            "ready" -> {
                shellReply = reply
                sendState()
            }
            "cover" -> setShellFull(message.optBoolean("full"))
            "select" -> account?.let { Games.select(it); keepRunning() }
            "power" -> account?.let {
                if (it.view != null) {
                    Games.stop(it)
                    if (Games.running.isEmpty()) stopService(Intent(this, GameService::class.java))
                } else {
                    Games.select(it)
                    keepRunning()
                }
            }
            "reload" -> account?.let(Games::reload)
            "home" -> account?.let(Games::home)
            "addGame" -> {
                val error = Games.addGame(message.optString("url"), message.optString("name"))
                if (error == null) keepRunning()
                post(JSONObject().put("type", "added").put("error", error ?: ""))
            }
            "addAccount" -> game?.let { Games.addAccount(it); keepRunning() }
            "rename" -> Games.rename(id, message.optString("name"))
            "remove" -> {
                account?.let(Games::removeAccount)
                game?.let(Games::removeGame)
                if (Games.running.isEmpty()) stopService(Intent(this, GameService::class.java))
            }
            "pickImport" -> pickImport()
            "import" -> Importer.start(this, message.optString("password"))
            "cancelImport" -> Importer.cancel(this)
            "exit" -> moveTaskToBack(true)
            "battery" -> askBattery()
            "report" -> shareReport()
        }
    }

    private fun setShellFull(full: Boolean) {
        if (full == shellFull) return
        shellFull = full
        shell.layoutParams = shell.layoutParams.apply { height = if (full) ViewGroup.LayoutParams.MATCH_PARENT else barHeight }
        // Com o menu aberto, a tela encolhe para o teclado e a lista rola. Com o jogo na frente, a tela só
        // sobe, como no Chrome: encolher o jogo muda a proporção da página, e há jogos que se refazem
        // inteiros com isso (o Valor Idle fechava o teclado e redesenhava a tela de entrada).
        window.setSoftInputMode(
            if (full) WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE else WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN,
        )
        root.requestApplyInsets()
        // A página transparente não escurece o jogo embaixo: o escurecido fica aqui.
        games.foreground = if (full) ColorDrawable(SCRIM) else null
    }

    @SuppressLint("RequiresFeature") // sem o recurso, a interface nem chega a pedir o estado
    private fun post(message: JSONObject) {
        shellReply?.postMessage(message.toString())
    }

    private fun sendState() {
        val list = JSONArray()
        for (game in Games.games) {
            val accounts = JSONArray()
            for (account in game.accounts) {
                accounts.put(
                    JSONObject().put("id", account.id).put("name", account.name)
                        .put("running", account.view != null).put("error", account.error ?: ""),
                )
            }
            list.put(JSONObject().put("id", game.id).put("name", game.name).put("url", game.url).put("icon", game.icon ?: "").put("accounts", accounts))
        }
        post(
            JSONObject().put("type", "state").put("games", list)
                .put("selected", Games.selected?.id ?: "")
                .put("version", packageManager.getPackageInfo(packageName, 0).versionName)
                .put("battery", getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName))
                .put("missingFeature", Games.missingFeature)
                .put("import", Importer.state()),
        )
    }

    @Suppress("DEPRECATION")
    private fun applyInsets(view: View, insets: WindowInsets): WindowInsets {
        if (Build.VERSION.SDK_INT >= 30) {
            val keyboard = if (shellFull) WindowInsets.Type.ime() else 0
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or keyboard)
            view.setPadding(i.left, i.top, i.right, i.bottom)
            return WindowInsets.CONSUMED
        }
        view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
        return insets.consumeSystemWindowInsets()
    }

    private fun render() {
        val wanted = Games.running.map { it.view!! }
        for (i in games.childCount - 1 downTo 0) if (games.getChildAt(i) !in wanted) games.removeViewAt(i)
        for (view in wanted) if (view.parent !== games) {
            (view.parent as? ViewGroup)?.removeView(view)
            games.addView(view)
        }
        for (account in Games.running) {
            val shown = account === Games.selected && account.error == null
            account.view?.visibility = if (shown) View.VISIBLE else View.INVISIBLE
        }
        sendState()
    }

    private fun keepRunning() {
        startForegroundService(Intent(this, GameService::class.java))
    }

    /** A extensão .idlefox não tem tipo conhecido: o seletor mostra todos os arquivos. */
    @Suppress("DEPRECATION") // a forma nova pede outra biblioteca
    private fun pickImport() = startActivityForResult(
        Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK_IMPORT,
    )

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == PICK_IMPORT && resultCode == RESULT_OK) data?.data?.let { Importer.open(this, it) }
    }

    @SuppressLint("BatteryLife") // a função do app é rodar em segundo plano
    private fun askBattery() = startActivity(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")),
    )

    private fun shareReport() = startActivity(
        Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, Report.text(this)), null),
    )

    private companion object {
        const val SHELL_ORIGIN = "https://appassets.androidplatform.net"
        const val BAR_DP = 52
        const val PICK_IMPORT = 1
        const val SCRIM = 0xB305060C.toInt() // #scrim em ui/style.css // mesma altura da barra em ui/style.css

        @SuppressLint("StaticFieldLeak") // trocada a cada tela nova e só comparada
        var current: MainActivity? = null
    }
}
