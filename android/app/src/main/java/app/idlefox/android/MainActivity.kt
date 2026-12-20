package app.idlefox.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.window.OnBackInvokedDispatcher

class MainActivity : Activity() {
    private lateinit var games: FrameLayout
    private lateinit var message: TextView
    private lateinit var tabs: List<Button>

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Games.init(this)
        games = FrameLayout(this)
        message = TextView(this).apply { gravity = Gravity.CENTER; textSize = 16f; setPadding(64, 64, 64, 64) }
        tabs = Games.accounts.map { account -> barButton(account.name) { Games.select(account); startKeeping() } }
        val menu = barButton("⋮") { showMenu(it) }
        val bar = LinearLayout(this).apply {
            tabs.forEach { addView(it, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)) }
            addView(menu, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(bar)
            addView(games, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            setOnApplyWindowInsetsListener { view, insets -> applyInsets(view, insets) }
        }
        setContentView(root)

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
        super.onDestroy()
    }

    @SuppressLint("GestureBackNavigation") // só para Android 12 ou anterior
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goBack()

    private fun goBack() {
        val view = Games.selected.view
        if (view?.canGoBack() == true) view.goBack() else moveTaskToBack(true)
    }

    private fun barButton(text: String, onClick: (View) -> Unit) = Button(this, null, android.R.attr.borderlessButtonStyle).apply {
        this.text = text
        isAllCaps = false
        setOnClickListener(onClick)
    }

    @Suppress("DEPRECATION")
    private fun applyInsets(view: View, insets: WindowInsets): WindowInsets {
        if (Build.VERSION.SDK_INT >= 30) {
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            view.setPadding(i.left, i.top, i.right, i.bottom)
            return WindowInsets.CONSUMED
        }
        view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
        return insets.consumeSystemWindowInsets()
    }

    private fun render() {
        if (Games.missingFeature) {
            tabs.forEach { it.isEnabled = false }
            message.text = "Este celular precisa de um Android System WebView mais novo. Atualize-o na Play Store e abra o IdleFox de novo."
        } else {
            message.text = "Toque em uma conta para ligar o Ro Classic.\n\nCada uma guarda seu próprio login."
        }
        val wanted = Games.running.map { it.view!! }
        for (i in games.childCount - 1 downTo 0) if (games.getChildAt(i) !in wanted) games.removeViewAt(i)
        if (message.parent == null) games.addView(message, 0)
        for (view in wanted) if (view.parent !== games) {
            (view.parent as? ViewGroup)?.removeView(view)
            games.addView(view)
        }
        Games.accounts.forEachIndexed { i, account ->
            val chosen = account === Games.selected
            account.view?.visibility = if (chosen) View.VISIBLE else View.INVISIBLE
            tabs[i].text = if (account.view != null) "● ${account.name}" else account.name
            tabs[i].setTextColor(if (chosen) getColor(R.color.accent) else Color.LTGRAY)
        }
        message.visibility = if (Games.selected.view == null) View.VISIBLE else View.GONE
    }

    private companion object {
        @SuppressLint("StaticFieldLeak") // trocada a cada tela nova e só comparada
        var current: MainActivity? = null
    }

    private fun startKeeping() {
        startForegroundService(Intent(this, GameService::class.java))
    }

    private fun showMenu(anchor: View) = PopupMenu(this, anchor).run {
        val account = Games.selected
        if (account.view != null) {
            menu.add("Recarregar ${account.name}").setOnMenuItemClickListener { account.view?.reload(); true }
            menu.add("Desligar ${account.name}").setOnMenuItemClickListener {
                Games.stop(account)
                if (Games.running.isEmpty()) stopService(Intent(this@MainActivity, GameService::class.java))
                true
            }
        }
        if (!getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)) {
            menu.add("Permitir uso com a tela apagada").setOnMenuItemClickListener { askBattery(); true }
        }
        menu.add("Enviar relatório").setOnMenuItemClickListener { shareReport(); true }
        show()
    }

    @SuppressLint("BatteryLife") // a função do app é rodar em segundo plano
    private fun askBattery() = startActivity(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")),
    )

    private fun shareReport() = startActivity(
        Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, Report.text(this)), null),
    )
}
