package app.idlefox.android

import android.app.ActivityManager
import android.content.Context
import android.net.TrafficStats
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.webkit.WebView
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Uma linha por minuto, em arquivo, para sobreviver se o Android fechar o app. Sem dados das contas. */
object Report {
    private const val MAX_BYTES = 300_000
    private var lastBytes = 0L

    private fun file(context: Context) = File(context.filesDir, "relatorio.txt")

    fun event(context: Context, text: String) {
        val file = file(context)
        if (file.length() > MAX_BYTES) file.writeText(file.readText().takeLast(MAX_BYTES / 2).substringAfter('\n'))
        file.appendText("${SimpleDateFormat("dd/MM HH:mm:ss", Locale.ROOT).format(Date())} $text\n")
    }

    fun minute(context: Context) {
        val power = context.getSystemService(PowerManager::class.java)
        val battery = context.getSystemService(BatteryManager::class.java)
        val memory = ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        val bytes = TrafficStats.getUidRxBytes(Process.myUid())
        val received = if (lastBytes in 1..bytes) (bytes - lastBytes) / 1024 else 0
        lastBytes = bytes
        val now = SystemClock.elapsedRealtime()
        val accounts = Games.running.joinToString("") {
            val gap = maxOf(it.longestGap, now - it.lastTick) / 1000
            val line = " | ${it.name}: ${it.ticks} sinais, maior pausa ${gap}s"
            it.ticks = 0
            it.longestGap = 0
            line
        }
        event(
            context,
            "tela ${if (power.isInteractive) "acesa" else "apagada"}${if (power.isDeviceIdleMode) " (repouso)" else ""}" +
                " | bateria ${battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)}%${if (battery.isCharging) " carregando" else ""}" +
                " | livre ${memory.availMem shr 20} MB | recebeu $received KB$accounts",
        )
    }

    fun text(context: Context): String {
        val memory = ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        val exempt = context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)
        val version = context.packageManager.getPackageInfo(context.packageName, 0).versionName
        val log = file(context).takeIf { it.exists() }?.readText() ?: ""
        return "IdleFox Android $version | ${Build.MANUFACTURER} ${Build.MODEL} | Android ${Build.VERSION.RELEASE}" +
            " | ${memory.totalMem shr 20} MB de RAM | WebView ${WebView.getCurrentWebViewPackage()?.versionName}" +
            " | bateria ${if (exempt) "liberada" else "não liberada"}\n$log"
    }
}
