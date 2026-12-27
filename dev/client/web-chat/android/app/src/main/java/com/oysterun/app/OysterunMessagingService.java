package com.oysterun.app;

import android.Manifest;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * P871-B: Single native FCM messaging service replacing @capacitor/push-notifications's
 * default MessagingService via AndroidManifest tools:node="remove".
 *
 * Enforces all 5 Android native foreground presentation contracts:
 * 1. onMessageReceived() NEVER calls PushNotificationsPlugin.sendRemoteMessage() (no duplicate banners);
 *    onNewToken() forwards to PushNotificationsPlugin.onNewToken() for active pairing refresh.
 * 2. Self-built PendingIntent carries "google.message_id" + ALL data extras + unique immutable PendingIntent.
 * 3. Same-Host same-Session foreground plays single system notification sound via RingtoneManager +
 *    AudioAttributes(USAGE_NOTIFICATION) without calling notificationManager.notify() (or stays silent if off).
 * 4. Reads MainActivity's thread-safe ForegroundState snapshot; never touches WebView off main thread.
 * 5. Other Host/Session/Mail/Agent/Test calls notify() once on oysterun_alerts_sound or oysterun_alerts_silent.
 */
public class OysterunMessagingService extends FirebaseMessagingService {

    private static final String TAG = "oysterun-fcm";
    private static final AtomicInteger NOTIFICATION_ID_SEQ = new AtomicInteger(1000);

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        PushNotificationsPlugin.onNewToken(token);
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);
        // Contract #1: NEVER call PushNotificationsPlugin.sendRemoteMessage(remoteMessage).
        OysterunPushChannels.ensureChannels(this);

        Map<String, String> data = remoteMessage.getData();
        RemoteMessage.Notification notif = remoteMessage.getNotification();
        String title = (notif != null && notif.getTitle() != null && !notif.getTitle().trim().isEmpty())
            ? notif.getTitle()
            : OysterunPushPresentation.firstNonEmpty(data, "title");
        if (title.isEmpty()) {
            title = "Oysterun";
        }
        String body = (notif != null && notif.getBody() != null && !notif.getBody().trim().isEmpty())
            ? notif.getBody()
            : OysterunPushPresentation.firstNonEmpty(data, "body");

        String messageId = remoteMessage.getMessageId();
        if (messageId == null || messageId.trim().isEmpty()) {
            messageId = OysterunPushPresentation.firstNonEmpty(
                data,
                "oysterun_matrix_event_id",
                "matrix_event_id",
                "focus_event_id"
            );
        }
        if (messageId.isEmpty()) {
            messageId = "oysterun-fcm-" + System.currentTimeMillis() + "-" + NOTIFICATION_ID_SEQ.incrementAndGet();
        }

        String hostId = OysterunPushPresentation.firstNonEmpty(data, "oysterun_host_id", "host_id");
        String sessionId = OysterunPushPresentation.firstNonEmpty(data, "oysterun_session_id", "host_session_id");
        String route = OysterunPushPresentation.firstNonEmpty(data, "oysterun_route", "url");
        String semanticType = OysterunPushPresentation.firstNonEmpty(data, "oysterun_type", "semantic_type");
        boolean soundEnabled = OysterunPushPresentation.resolveSoundEnabled(data);

        OysterunPushPresentation.IncomingMessage incoming = new OysterunPushPresentation.IncomingMessage(
            messageId,
            title,
            body,
            hostId,
            sessionId,
            route,
            semanticType,
            soundEnabled,
            data
        );

        // Contract #4: read thread-safe snapshot maintained by MainActivity/OysterunAndroidPushPlugin.
        OysterunPushPresentation.ForegroundState foregroundState = OysterunPushPresentation.getForegroundState();
        OysterunPushPresentation.Decision decision = OysterunPushPresentation.decide(foregroundState, incoming);

        if (decision.action == OysterunPushPresentation.Action.SUPPRESS_SILENT) {
            return;
        }

        if (decision.action == OysterunPushPresentation.Action.PLAY_SOUND_ONLY) {
            playSystemNotificationSoundOnce();
            return;
        }

        postBannerNotification(incoming, decision);
    }

    private void playSystemNotificationSoundOnce() {
        try {
            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (soundUri == null) return;
            Ringtone ringtone = RingtoneManager.getRingtone(getApplicationContext(), soundUri);
            if (ringtone == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                ringtone.setAudioAttributes(
                    new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                );
            }
            ringtone.play();
        } catch (Exception err) {
            Log.w(TAG, "Unable to play foreground notification sound", err);
        }
    }

    private void postBannerNotification(
        OysterunPushPresentation.IncomingMessage incoming,
        OysterunPushPresentation.Decision decision
    ) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            Log.i(TAG, "Skipping notification banner: POST_NOTIFICATIONS not granted");
            return;
        }

        int notificationId = NOTIFICATION_ID_SEQ.incrementAndGet();

        // Contract #2: carry "google.message_id" + ALL data extras so PushNotificationsPlugin.handleOnNewIntent()
        // and cold-start BridgeActivity emit pushNotificationActionPerformed cleanly.
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        launchIntent.putExtra("google.message_id", incoming.messageId);
        for (Map.Entry<String, String> entry : incoming.data.entrySet()) {
            launchIntent.putExtra(entry.getKey(), entry.getValue());
        }

        int pendingIntentFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingIntentFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(
            this,
            notificationId,
            launchIntent,
            pendingIntentFlags
        );

        int smallIcon = getApplicationInfo().icon;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, decision.channelId)
            .setSmallIcon(smallIcon)
            .setContentTitle(incoming.title)
            .setContentText(incoming.body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(incoming.body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentIntent);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            if (decision.action == OysterunPushPresentation.Action.SHOW_BANNER_SOUND) {
                Uri defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                builder.setSound(defaultSound);
            } else {
                builder.setSound(null);
                builder.setVibrate(new long[0]);
            }
        }

        NotificationManagerCompat.from(this).notify(notificationId, builder.build());
    }
}
