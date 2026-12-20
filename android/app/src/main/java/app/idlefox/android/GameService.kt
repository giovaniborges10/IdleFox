package app.idlefox.android

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager

/** Mantém o processo vivo e a CPU acordada enquanto houver conta ligada. */
class GameService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val everyMinute = object : Runnable {
        override fun run() {
            Report.minute(this@GameService)
            handler.postDelayed(this, 60_000)
        }
    }
    private lateinit var wakeLock: PowerManager.WakeLock

    override fun onBind(intent: Intent?) = null

    @SuppressLint("WakelockTimeout") // dura enquanto a pessoa deixar contas ligadas
    override fun onCreate() {
        super.onCreate()
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        startForeground(1, notification(), type)
        wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "IdleFox:jogos")
        wakeLock.acquire()
        Report.event(this, "serviço iniciado")
        handler.postDelayed(everyMinute, 60_000)
        Games.init(this)
        if (!Games.missingFeature) Games.restore()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) Games.stopAll()
        if (Games.running.isEmpty()) {
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(everyMinute)
        wakeLock.release()
        Report.event(this, "serviço encerrado")
        super.onDestroy()
    }

    private fun notification(): Notification {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel("jogos", "Jogos rodando", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 0, Intent(this, GameService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, "jogos")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("IdleFox")
            .setContentText("Jogos rodando, mesmo com a tela apagada")
            .setContentIntent(open)
            .setOngoing(true)
            .setForegroundServiceBehavior31()
            .addAction(Notification.Action.Builder(null, "Desligar tudo", stop).build())
            .build()
    }

    private fun Notification.Builder.setForegroundServiceBehavior31() = apply {
        if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }

    companion object {
        const val ACTION_STOP = "app.idlefox.android.STOP"
    }
}
