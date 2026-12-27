package com.oysterun.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

/**
 * P871-B: Two immutable Android NotificationChannels created idempotently on API 26+.
 * Never deletes or recreates channels when the user toggles sound preferences.
 */
public final class OysterunPushChannels {

    public static final String CHANNEL_SOUND = "oysterun_alerts_sound";
    public static final String CHANNEL_SILENT = "oysterun_alerts_silent";

    private static final String CHANNEL_SOUND_NAME = "Oysterun Notifications";
    private static final String CHANNEL_SOUND_DESC = "Alerts with notification sound";
    private static final String CHANNEL_SILENT_NAME = "Oysterun Silent Notifications";
    private static final String CHANNEL_SILENT_DESC = "Alerts without notification sound";

    private OysterunPushChannels() {}

    public static void ensureChannels(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }

        if (manager.getNotificationChannel(CHANNEL_SOUND) == null) {
            NotificationChannel soundChannel = new NotificationChannel(
                CHANNEL_SOUND,
                CHANNEL_SOUND_NAME,
                NotificationManager.IMPORTANCE_HIGH
            );
            soundChannel.setDescription(CHANNEL_SOUND_DESC);
            Uri defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            AudioAttributes audioAttrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            soundChannel.setSound(defaultSound, audioAttrs);
            soundChannel.enableVibration(true);
            manager.createNotificationChannel(soundChannel);
        }

        if (manager.getNotificationChannel(CHANNEL_SILENT) == null) {
            NotificationChannel silentChannel = new NotificationChannel(
                CHANNEL_SILENT,
                CHANNEL_SILENT_NAME,
                NotificationManager.IMPORTANCE_HIGH
            );
            silentChannel.setDescription(CHANNEL_SILENT_DESC);
            silentChannel.setSound(null, null);
            silentChannel.enableVibration(false);
            manager.createNotificationChannel(silentChannel);
        }
    }
}
