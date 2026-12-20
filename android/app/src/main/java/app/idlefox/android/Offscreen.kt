package app.idlefox.android

import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout

/**
 * Janela invisível, em uma tela virtual do próprio app, que guarda os jogos quando a tela do
 * IdleFox não existe. Sem janela nenhuma, o Chromium os trata como escondidos e quase os para.
 */
class Offscreen(context: Context) {
    private val container: FrameLayout

    init {
        val metrics = context.resources.displayMetrics
        // Sem superfície: nada é desenhado.
        val display = context.getSystemService(DisplayManager::class.java)
            .createVirtualDisplay("IdleFox", metrics.widthPixels, metrics.heightPixels, metrics.densityDpi, null, 0)
        val window = Presentation(context, display.display)
        container = FrameLayout(window.context)
        window.setContentView(container)
        window.show()
    }

    fun hold(view: View) {
        (view.parent as? ViewGroup)?.removeView(view)
        container.addView(view)
    }
}
