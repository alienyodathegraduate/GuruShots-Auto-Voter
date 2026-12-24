package ro.grg.autovoter;

import android.app.*;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

// Serviciu cu notificare permanenta: tine procesul viu cu ecranul stins.
public class KeepService extends Service {
    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "stop".equals(intent.getAction())) {
            Engine.get(this).release();
            stopForeground(true);
            stopSelf();
            ActivityManager am = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
            for (ActivityManager.AppTask t : am.getAppTasks()) t.finishAndRemoveTask();
            android.os.Process.killProcess(android.os.Process.myPid());
            return START_NOT_STICKY;
        }
        Notification.Builder b = new Notification.Builder(this);
        if (Build.VERSION.SDK_INT >= 26) try {
            Class<?> channel = Class.forName("android.app.NotificationChannel");
            Object c = channel.getConstructor(String.class, CharSequence.class, int.class).newInstance("grg", "GRG AutoVoter", 2);
            NotificationManager.class.getMethod("createNotificationChannel", channel).invoke(getSystemService(NOTIFICATION_SERVICE), c);
            Notification.Builder.class.getMethod("setChannelId", String.class).invoke(b, "grg");
        } catch (Exception e) { throw new RuntimeException(e); }
        b.setSmallIcon(R.drawable.icon).setContentTitle("GRG AutoVoter este activ").setOngoing(true)
            .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), 0x04000000))
            .addAction(0, "Opreste", PendingIntent.getService(this, 1, new Intent(this, KeepService.class).setAction("stop"), 0x04000000));
        startForeground(1, b.build());
        Engine.get(this).updateLock();
        return START_STICKY;
    }
}
