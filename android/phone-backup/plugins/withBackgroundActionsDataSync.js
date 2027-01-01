const fs = require('fs');
const path = require('path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('expo/config-plugins');

const BACKGROUND_ACTIONS_SERVICE = 'com.asterinet.react.bgactions.RNBackgroundActionsTask';
const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
const DATA_SYNC_PERMISSION = 'android.permission.FOREGROUND_SERVICE_DATA_SYNC';
const WAKE_LOCK_MODULE_NAME = 'PhoneBackupWakeLock';
const WIDGET_MODULE_NAME = 'PhoneBackupWidget';
const WIDGET_PROVIDER_CLASS = 'BackupWidgetProvider';
const QUIZ_WIDGET_PROVIDER_CLASS = 'QuizWidgetProvider';
const SYNC_NOW_WIDGET_PROVIDER_CLASS = 'SyncNowWidgetProvider';
const STREAK_STATUS_WIDGET_PROVIDER_CLASS = 'StreakStatusWidgetProvider';
const ON_THIS_DAY_WIDGET_PROVIDER_CLASS = 'OnThisDayWidgetProvider';

function ensureUsesPermission(androidManifest, permissionName) {
  androidManifest.manifest['uses-permission'] =
    androidManifest.manifest['uses-permission'] || [];

  const permissions = androidManifest.manifest['uses-permission'];
  const exists = permissions.some(
    (permission) => permission?.$?.['android:name'] === permissionName
  );

  if (!exists) {
    permissions.push({ $: { 'android:name': permissionName } });
  }
}

function ensureBackgroundActionsService(androidManifest) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.service = mainApplication.service || [];

  let service = mainApplication.service.find((candidate) => {
    const name = candidate?.$?.['android:name'];
    return name === BACKGROUND_ACTIONS_SERVICE || name === '.RNBackgroundActionsTask';
  });

  if (!service) {
    service = { $: { 'android:name': BACKGROUND_ACTIONS_SERVICE } };
    mainApplication.service.push(service);
  }

  service.$['android:name'] = BACKGROUND_ACTIONS_SERVICE;
  service.$['android:foregroundServiceType'] = 'dataSync';
}

function ensureWidgetReceiver(androidManifest, packageName) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.receiver = mainApplication.receiver || [];

  const receiverName = `${packageName}.${WIDGET_PROVIDER_CLASS}`;

  let receiver = mainApplication.receiver.find((candidate) => {
    return candidate?.$?.['android:name'] === receiverName;
  });

  if (!receiver) {
    receiver = { $: {} };
    mainApplication.receiver.push(receiver);
  }

  receiver.$['android:name'] = receiverName;
  receiver.$['android:exported'] = 'true';
  receiver.$['android:label'] = 'Memories & Roulette';

  receiver['intent-filter'] = receiver['intent-filter'] || [{}];
  receiver['intent-filter'][0].action = [
    { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
    { $: { 'android:name': `${packageName}.ACTION_WIDGET_REFRESH` } },
    { $: { 'android:name': `${packageName}.ACTION_WIDGET_TOGGLE_MODE` } },
  ];

  receiver['meta-data'] = [
    {
      $: {
        'android:name': 'android.appwidget.provider',
        'android:resource': '@xml/backup_widget_info',
      },
    },
  ];
}

function ensureQuizWidgetReceiver(androidManifest, packageName) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.receiver = mainApplication.receiver || [];

  const receiverName = `${packageName}.${QUIZ_WIDGET_PROVIDER_CLASS}`;

  let receiver = mainApplication.receiver.find((candidate) => {
    return candidate?.$?.['android:name'] === receiverName;
  });

  if (!receiver) {
    receiver = { $: {} };
    mainApplication.receiver.push(receiver);
  }

  receiver.$['android:name'] = receiverName;
  receiver.$['android:exported'] = 'true';
  receiver.$['android:label'] = 'Guess the Year';

  receiver['intent-filter'] = receiver['intent-filter'] || [{}];
  receiver['intent-filter'][0].action = [
    { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
    { $: { 'android:name': `${packageName}.ACTION_QUIZ_ANSWER` } },
    { $: { 'android:name': `${packageName}.ACTION_QUIZ_NEXT` } },
  ];

  receiver['meta-data'] = [
    {
      $: {
        'android:name': 'android.appwidget.provider',
        'android:resource': '@xml/quiz_widget_info',
      },
    },
  ];
}

function ensureSyncNowWidgetReceiver(androidManifest, packageName) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.receiver = mainApplication.receiver || [];

  const receiverName = `${packageName}.${SYNC_NOW_WIDGET_PROVIDER_CLASS}`;

  let receiver = mainApplication.receiver.find((candidate) => {
    return candidate?.$?.['android:name'] === receiverName;
  });

  if (!receiver) {
    receiver = { $: {} };
    mainApplication.receiver.push(receiver);
  }

  receiver.$['android:name'] = receiverName;
  receiver.$['android:exported'] = 'true';
  receiver.$['android:label'] = 'Sync Now';

  receiver['intent-filter'] = receiver['intent-filter'] || [{}];
  receiver['intent-filter'][0].action = [
    { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
  ];

  receiver['meta-data'] = [
    {
      $: {
        'android:name': 'android.appwidget.provider',
        'android:resource': '@xml/sync_now_widget_info',
      },
    },
  ];
}

function ensureStreakStatusWidgetReceiver(androidManifest, packageName) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.receiver = mainApplication.receiver || [];

  const receiverName = `${packageName}.${STREAK_STATUS_WIDGET_PROVIDER_CLASS}`;

  let receiver = mainApplication.receiver.find((candidate) => {
    return candidate?.$?.['android:name'] === receiverName;
  });

  if (!receiver) {
    receiver = { $: {} };
    mainApplication.receiver.push(receiver);
  }

  receiver.$['android:name'] = receiverName;
  receiver.$['android:exported'] = 'true';
  receiver.$['android:label'] = 'Backup Streak & Status';

  receiver['intent-filter'] = receiver['intent-filter'] || [{}];
  receiver['intent-filter'][0].action = [
    { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
  ];

  receiver['meta-data'] = [
    {
      $: {
        'android:name': 'android.appwidget.provider',
        'android:resource': '@xml/streak_status_widget_info',
      },
    },
  ];
}

function ensureOnThisDayWidgetReceiver(androidManifest, packageName) {
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.receiver = mainApplication.receiver || [];

  const receiverName = `${packageName}.${ON_THIS_DAY_WIDGET_PROVIDER_CLASS}`;

  let receiver = mainApplication.receiver.find((candidate) => {
    return candidate?.$?.['android:name'] === receiverName;
  });

  if (!receiver) {
    receiver = { $: {} };
    mainApplication.receiver.push(receiver);
  }

  receiver.$['android:name'] = receiverName;
  receiver.$['android:exported'] = 'true';
  receiver.$['android:label'] = 'On This Day';

  receiver['intent-filter'] = receiver['intent-filter'] || [{}];
  receiver['intent-filter'][0].action = [
    { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
    { $: { 'android:name': `${packageName}.ACTION_OTD_REFRESH` } },
    { $: { 'android:name': `${packageName}.ACTION_OTD_NEXT` } },
  ];

  receiver['meta-data'] = [
    {
      $: {
        'android:name': 'android.appwidget.provider',
        'android:resource': '@xml/on_this_day_widget_info',
      },
    },
  ];
}

function getAndroidPackageName(config) {
  return config.android?.package || 'com.aabirshupto.phonebackup';
}

function getPackagePath(packageName) {
  return packageName.split('.').join(path.sep);
}

function writeJavaFile(javaDir, fileName, contents) {
  fs.writeFileSync(path.join(javaDir, fileName), contents, 'utf8');
}

function writeNativeModules(projectRoot, packageName) {
  const packagePath = getPackagePath(packageName);
  const javaDir = path.join(projectRoot, 'app', 'src', 'main', 'java', packagePath);
  fs.mkdirSync(javaDir, { recursive: true });

  writeJavaFile(
    javaDir,
    'BackupWakeLockModule.java',
    `package ${packageName};

import android.content.Context;
import android.os.PowerManager;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;

public class BackupWakeLockModule extends ReactContextBaseJavaModule {
  private static final String MODULE_NAME = "${WAKE_LOCK_MODULE_NAME}";
  private static final String WAKE_LOCK_TAG_SUFFIX = ":PhoneBackupSync";
  private static final long MAX_WAKE_LOCK_MS = 12L * 60L * 60L * 1000L;
  private static PowerManager.WakeLock wakeLock;

  public BackupWakeLockModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @NonNull
  @Override
  public String getName() {
    return MODULE_NAME;
  }

  @ReactMethod
  public void acquire(Promise promise) {
    synchronized (BackupWakeLockModule.class) {
      try {
        if (wakeLock != null && wakeLock.isHeld()) {
          promise.resolve(null);
          return;
        }

        Context context = getReactApplicationContext().getApplicationContext();
        PowerManager powerManager = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        if (powerManager == null) {
          promise.reject("E_WAKE_LOCK_UNAVAILABLE", "PowerManager is unavailable");
          return;
        }

        wakeLock = powerManager.newWakeLock(
          PowerManager.PARTIAL_WAKE_LOCK,
          context.getPackageName() + WAKE_LOCK_TAG_SUFFIX
        );
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire(MAX_WAKE_LOCK_MS);
        promise.resolve(null);
      } catch (Exception exception) {
        promise.reject("E_WAKE_LOCK_ACQUIRE_FAILED", exception);
      }
    }
  }

  @ReactMethod
  public void release(Promise promise) {
    synchronized (BackupWakeLockModule.class) {
      try {
        if (wakeLock != null && wakeLock.isHeld()) {
          wakeLock.release();
        }
        wakeLock = null;
        promise.resolve(null);
      } catch (Exception exception) {
        promise.reject("E_WAKE_LOCK_RELEASE_FAILED", exception);
      }
    }
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'BackupWidgetModule.java',
    `package ${packageName};

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;

public class BackupWidgetModule extends ReactContextBaseJavaModule {
  private static final String MODULE_NAME = "${WIDGET_MODULE_NAME}";
  public static final String PREFS_NAME = "backup_widget_prefs";
  public static final String KEY_SERVER_IP = "server_ip";
  public static final String KEY_SERVER_PORT = "server_port";
  public static final String KEY_TOKEN = "token";
  public static final String KEY_DEVICE_ID = "device_id";
  public static final String KEY_LAST_SYNC_MS = "last_sync_ms";
  public static final String KEY_TOTAL_SYNCED = "total_synced";
  public static final String KEY_TOTAL_BYTES = "total_bytes";
  public static final String KEY_PENDING_COUNT = "pending_count";
  public static final String KEY_FAILED_COUNT = "failed_count";
  public static final String KEY_STREAK_CURRENT = "streak_current";
  public static final String KEY_STREAK_LONGEST = "streak_longest";
  public static final String KEY_STREAK_AT_RISK = "streak_at_risk";
  public static final String KEY_SYNCING = "syncing";
  public static final String KEY_SERVER_LABEL = "server_label";

  public BackupWidgetModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @NonNull
  @Override
  public String getName() {
    return MODULE_NAME;
  }

  @ReactMethod
  public void updateServerConfig(String ip, double port, String token, String deviceId, Promise promise) {
    try {
      Context context = getReactApplicationContext().getApplicationContext();
      String cleanIp = normalizeHost(ip);
      int cleanPort = (int) port;
      if (cleanPort < 1 || cleanPort > 65535) {
        cleanPort = 8000;
      }
      String cleanToken = token == null ? "" : token.trim();
      String cleanDeviceId = deviceId == null ? "" : deviceId.trim();

      SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
      String prevIp = prefs.getString(KEY_SERVER_IP, "");
      int prevPort = prefs.getInt(KEY_SERVER_PORT, 8000);
      String prevToken = prefs.getString(KEY_TOKEN, "");
      String prevDeviceId = prefs.getString(KEY_DEVICE_ID, "");

      boolean endpointChanged = !cleanIp.equals(prevIp)
        || cleanPort != prevPort
        || !cleanDeviceId.equals(prevDeviceId);
      boolean configChanged = endpointChanged || !cleanToken.equals(prevToken);

      prefs.edit()
        .putString(KEY_SERVER_IP, cleanIp)
        .putInt(KEY_SERVER_PORT, cleanPort)
        .putString(KEY_TOKEN, cleanToken)
        .putString(KEY_DEVICE_ID, cleanDeviceId)
        .apply();

      if (endpointChanged) {
        BackupWidgetProvider.resetForServerChange(context);
        QuizWidgetProvider.resetForServerChange(context);
        OnThisDayWidgetProvider.resetForServerChange(context);
        prefs.edit()
          .remove(KEY_LAST_SYNC_MS)
          .remove(KEY_TOTAL_SYNCED)
          .remove(KEY_TOTAL_BYTES)
          .remove(KEY_SERVER_LABEL)
          .putBoolean(KEY_SYNCING, false)
          .apply();
      }

      requestWidgetUpdate(context, configChanged);
      promise.resolve(true);
    } catch (Exception exception) {
      promise.reject("E_WIDGET_CONFIG_FAILED", exception);
    }
  }

  private static String normalizeHost(String raw) {
    if (raw == null) return "";
    String host = raw.trim();
    if (host.startsWith("http://")) {
      host = host.substring(7);
    } else if (host.startsWith("https://")) {
      host = host.substring(8);
    }
    int slashIdx = host.indexOf('/');
    if (slashIdx >= 0) {
      host = host.substring(0, slashIdx);
    }
    return host.trim();
  }

  @ReactMethod
  public void refreshWidget(Promise promise) {
    try {
      requestWidgetUpdate(getReactApplicationContext().getApplicationContext(), false);
      promise.resolve(true);
    } catch (Exception exception) {
      promise.reject("E_WIDGET_REFRESH_FAILED", exception);
    }
  }

  @ReactMethod
  public void refreshQuizWidget(Promise promise) {
    try {
      Context context = getReactApplicationContext().getApplicationContext();
      AppWidgetManager manager = AppWidgetManager.getInstance(context);
      ComponentName quizProvider = new ComponentName(context, QuizWidgetProvider.class);
      int[] quizIds = manager.getAppWidgetIds(quizProvider);
      if (quizIds != null && quizIds.length > 0) {
        QuizWidgetProvider.updateWidgets(context, manager, quizIds, true);
      }
      promise.resolve(true);
    } catch (Exception exception) {
      promise.reject("E_QUIZ_WIDGET_REFRESH_FAILED", exception);
    }
  }

  private static int safeNonNegativeInt(ReadableMap map, String key) {
    double raw = map.getDouble(key);
    if (Double.isNaN(raw) || Double.isInfinite(raw) || raw <= 0.0) return 0;
    if (raw >= Integer.MAX_VALUE) return Integer.MAX_VALUE;
    return (int) Math.round(raw);
  }

  private static long safeNonNegativeLong(ReadableMap map, String key) {
    double raw = map.getDouble(key);
    if (Double.isNaN(raw) || Double.isInfinite(raw) || raw <= 0.0) return 0L;
    if (raw >= Long.MAX_VALUE) return Long.MAX_VALUE;
    return (long) raw;
  }

  @ReactMethod
  public void updateBackupSnapshot(ReadableMap snapshot, Promise promise) {
    try {
      Context context = getReactApplicationContext().getApplicationContext();
      SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
      SharedPreferences.Editor editor = prefs.edit();
      if (snapshot != null) {
        if (snapshot.hasKey("lastSyncMs") && !snapshot.isNull("lastSyncMs")) {
          editor.putLong(KEY_LAST_SYNC_MS, safeNonNegativeLong(snapshot, "lastSyncMs"));
        }
        if (snapshot.hasKey("totalSynced") && !snapshot.isNull("totalSynced")) {
          editor.putInt(KEY_TOTAL_SYNCED, safeNonNegativeInt(snapshot, "totalSynced"));
        }
        if (snapshot.hasKey("totalBytes") && !snapshot.isNull("totalBytes")) {
          editor.putLong(KEY_TOTAL_BYTES, safeNonNegativeLong(snapshot, "totalBytes"));
        }
        if (snapshot.hasKey("pendingCount") && !snapshot.isNull("pendingCount")) {
          editor.putInt(KEY_PENDING_COUNT, safeNonNegativeInt(snapshot, "pendingCount"));
        }
        if (snapshot.hasKey("failedCount") && !snapshot.isNull("failedCount")) {
          editor.putInt(KEY_FAILED_COUNT, safeNonNegativeInt(snapshot, "failedCount"));
        }
        if (snapshot.hasKey("streakCurrent") && !snapshot.isNull("streakCurrent")) {
          editor.putInt(KEY_STREAK_CURRENT, safeNonNegativeInt(snapshot, "streakCurrent"));
        }
        if (snapshot.hasKey("streakLongest") && !snapshot.isNull("streakLongest")) {
          editor.putInt(KEY_STREAK_LONGEST, safeNonNegativeInt(snapshot, "streakLongest"));
        }
        if (snapshot.hasKey("streakAtRisk") && !snapshot.isNull("streakAtRisk")) {
          editor.putBoolean(KEY_STREAK_AT_RISK, snapshot.getBoolean("streakAtRisk"));
        }
        if (snapshot.hasKey("syncing") && !snapshot.isNull("syncing")) {
          editor.putBoolean(KEY_SYNCING, snapshot.getBoolean("syncing"));
        }
        if (snapshot.hasKey("serverLabel") && !snapshot.isNull("serverLabel")) {
          editor.putString(KEY_SERVER_LABEL, snapshot.getString("serverLabel"));
        }
      }
      editor.apply();
      SyncNowWidgetProvider.updateAll(context);
      StreakStatusWidgetProvider.updateAll(context);
      promise.resolve(true);
    } catch (Exception exception) {
      promise.reject("E_WIDGET_SNAPSHOT_FAILED", exception);
    }
  }

  @ReactMethod
  public void refreshAllWidgets(Promise promise) {
    try {
      requestWidgetUpdate(getReactApplicationContext().getApplicationContext(), true);
      promise.resolve(true);
    } catch (Exception exception) {
      promise.reject("E_WIDGET_REFRESH_ALL_FAILED", exception);
    }
  }

  private void requestWidgetUpdate(Context context, boolean forceNew) {
    AppWidgetManager manager = AppWidgetManager.getInstance(context);
    ComponentName provider = new ComponentName(context, BackupWidgetProvider.class);
    int[] appWidgetIds = manager.getAppWidgetIds(provider);
    if (appWidgetIds != null && appWidgetIds.length > 0) {
      BackupWidgetProvider.updateWidgets(context, manager, appWidgetIds, forceNew);
    }
    ComponentName quizProvider = new ComponentName(context, QuizWidgetProvider.class);
    int[] quizIds = manager.getAppWidgetIds(quizProvider);
    if (quizIds != null && quizIds.length > 0) {
      QuizWidgetProvider.updateWidgets(context, manager, quizIds, forceNew);
    }
    ComponentName otdProvider = new ComponentName(context, OnThisDayWidgetProvider.class);
    int[] otdIds = manager.getAppWidgetIds(otdProvider);
    if (otdIds != null && otdIds.length > 0) {
      OnThisDayWidgetProvider.updateWidgets(context, manager, otdIds, forceNew, false);
    }
    SyncNowWidgetProvider.updateAll(context);
    StreakStatusWidgetProvider.updateAll(context);
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'BackupWidgetProvider.java',
    `package ${packageName};

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class BackupWidgetProvider extends AppWidgetProvider {
  public static final String ACTION_REFRESH = "${packageName}.ACTION_WIDGET_REFRESH";
  public static final String ACTION_TOGGLE_MODE = "${packageName}.ACTION_WIDGET_TOGGLE_MODE";

  private static final String KEY_MODE = "memories_widget_mode";
  private static final String KEY_LAST_PATH = "memories_widget_last_path";
  private static final String KEY_LAST_LABEL = "memories_widget_last_label";
  private static final String KEY_LAST_SUBTITLE = "memories_widget_last_subtitle";
  private static final String KEY_LAST_DEEPLINK = "memories_widget_last_deeplink";
  private static final String KEY_LAST_SOURCE = "memories_widget_last_source";
  private static final String KEY_LAST_SOURCE_TYPE = "memories_widget_last_source_type";
  private static final String KEY_LAST_SOURCE_ID = "memories_widget_last_source_id";
  private static final String KEY_LAST_SOURCE_LABEL = "memories_widget_last_source_label";
  private static final String KEY_LAST_SIZE = "memories_widget_last_size";
  private static final String KEY_LAST_CAPTURE_TIME = "memories_widget_last_capture_time";
  private static final String KEY_LAST_IS_VIDEO = "memories_widget_last_is_video";
  private static final String KEY_LAST_YEAR = "memories_widget_last_year";
  private static final String KEY_LAST_YEARS_AGO = "memories_widget_last_years_ago";
  private static final String KEY_LAST_DAY = "memories_widget_last_day";
  private static final String MODE_AUTO = "auto";
  private static final String MODE_RANDOM = "random";
  private static final String CACHE_FILE = "memories_widget_thumb.jpg";

  private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
  private static final int CONNECT_TIMEOUT_MS = 8000;
  private static final int READ_TIMEOUT_MS = 8000;
  private static final int MAX_THUMBNAIL_PX = 480;
  private static final int MAX_IMAGE_BYTES = 8 * 1024 * 1024;
  private static final int MAX_JSON_BYTES = 4 * 1024 * 1024;
  private static final int REQ_OPEN = 1001;
  private static final int REQ_REFRESH = 1002;
  private static final int REQ_TOGGLE_MODE = 1003;

  @Override
  public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
    final PendingResult pendingResult = goAsync();
    updateWidgetsInternal(context.getApplicationContext(), appWidgetManager, appWidgetIds, false, pendingResult);
  }

  @Override
  public void onReceive(Context context, Intent intent) {
    super.onReceive(context, intent);
    if (intent == null || intent.getAction() == null) return;
    String action = intent.getAction();
    if (!ACTION_REFRESH.equals(action) && !ACTION_TOGGLE_MODE.equals(action)) {
      return;
    }

    Context appContext = context.getApplicationContext();
    AppWidgetManager manager = AppWidgetManager.getInstance(appContext);
    int[] ids = manager.getAppWidgetIds(new ComponentName(appContext, BackupWidgetProvider.class));
    if (ids == null || ids.length == 0) return;

    if (ACTION_TOGGLE_MODE.equals(action)) {
      SharedPreferences prefs = appContext.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      String current = prefs.getString(KEY_MODE, MODE_AUTO);
      String next = MODE_RANDOM.equals(current) ? MODE_AUTO : MODE_RANDOM;
      prefs.edit().putString(KEY_MODE, next).apply();
    }

    // Immediate visual feedback using cached bitmap while network fetches next item
    WidgetContent cached = loadCachedContent(appContext);
    String mode = getMode(appContext);
    for (int id : ids) {
      RemoteViews loadingViews = buildRemoteViews(appContext, cached, mode, true);
      manager.updateAppWidget(id, loadingViews);
    }

    final PendingResult pendingResult = goAsync();
    updateWidgetsInternal(appContext, manager, ids, true, pendingResult);
  }

  public static void updateWidgets(Context context, final AppWidgetManager appWidgetManager, final int[] appWidgetIds) {
    updateWidgets(context, appWidgetManager, appWidgetIds, false);
  }

  public static void updateWidgets(Context context, final AppWidgetManager appWidgetManager, final int[] appWidgetIds, final boolean forceNew) {
    updateWidgetsInternal(context.getApplicationContext(), appWidgetManager, appWidgetIds, forceNew, null);
  }

  static void resetForServerChange(Context context) {
    try {
      SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      prefs.edit()
        .remove(KEY_LAST_PATH)
        .remove(KEY_LAST_LABEL)
        .remove(KEY_LAST_SUBTITLE)
        .remove(KEY_LAST_DEEPLINK)
        .remove(KEY_LAST_SOURCE)
        .remove(KEY_LAST_SOURCE_TYPE)
        .remove(KEY_LAST_SOURCE_ID)
        .remove(KEY_LAST_SOURCE_LABEL)
        .remove(KEY_LAST_SIZE)
        .remove(KEY_LAST_CAPTURE_TIME)
        .remove(KEY_LAST_IS_VIDEO)
        .remove(KEY_LAST_YEAR)
        .remove(KEY_LAST_YEARS_AGO)
        .remove(KEY_LAST_DAY)
        .apply();
      File cacheFile = new File(context.getCacheDir(), CACHE_FILE);
      if (cacheFile.exists()) {
        //noinspection ResultOfMethodCallIgnored
        cacheFile.delete();
      }
    } catch (Exception ignored) {}
  }

  static String buildBaseUrl(String ip, int port) {
    if (ip == null) return "";
    String host = ip.trim();
    if (host.startsWith("http://") || host.startsWith("https://")) {
      int schemeEnd = host.indexOf("://") + 3;
      host = host.substring(schemeEnd);
    }
    int slashIdx = host.indexOf('/');
    if (slashIdx >= 0) {
      host = host.substring(0, slashIdx);
    }
    int safePort = (port >= 1 && port <= 65535) ? port : 8000;
    if (host.contains(":") && !host.startsWith("[")) {
      host = "[" + host + "]";
    }
    return "http://" + host + ":" + safePort;
  }

  static String encodeQueryParam(String value) {
    try {
      return URLEncoder.encode(value == null ? "" : value, "UTF-8").replace("+", "%20");
    } catch (Exception ignored) {
      return "";
    }
  }

  private static String todayKey() {
    Calendar cal = Calendar.getInstance();
    return String.format(
      Locale.US,
      "%04d-%02d-%02d",
      cal.get(Calendar.YEAR),
      cal.get(Calendar.MONTH) + 1,
      cal.get(Calendar.DAY_OF_MONTH)
    );
  }

  private static void updateWidgetsInternal(
    final Context appContext,
    final AppWidgetManager appWidgetManager,
    final int[] appWidgetIds,
    final boolean forceNew,
    final PendingResult pendingResult
  ) {
    EXECUTOR.execute(new Runnable() {
      @Override
      public void run() {
        try {
          String mode = getMode(appContext);
          // Preserve the currently displayed widget photo across passive app-open /
          // onUpdate refreshes so tapping the widget never swaps the photo behind the user.
          if (!forceNew) {
            SharedPreferences prefs = appContext.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
            String lastDay = prefs.getString(KEY_LAST_DAY, "");
            WidgetContent cached = loadCachedContent(appContext);
            if (cached != null && cached.bitmap != null && todayKey().equals(lastDay)) {
              for (int appWidgetId : appWidgetIds) {
                RemoteViews views = buildRemoteViews(appContext, cached, mode, false, false);
                appWidgetManager.updateAppWidget(appWidgetId, views);
              }
              return;
            }
          }

          WidgetContent content = fetchWidgetContent(appContext, mode, forceNew);
          boolean offlineFallback = false;
          if (content != null) {
            saveCachedContent(appContext, content);
            if (!forceNew && "today".equals(content.source)) {
              BackupRewindNotifier.maybeNotify(appContext, content.bitmap, content.label);
            }
          } else {
            if (!forceNew && MODE_AUTO.equals(mode)) {
              BackupRewindNotifier.clearForNewDay(appContext);
            }
            content = loadCachedContent(appContext);
            offlineFallback = forceNew;
          }

          for (int appWidgetId : appWidgetIds) {
            RemoteViews views = buildRemoteViews(appContext, content, mode, false, offlineFallback);
            appWidgetManager.updateAppWidget(appWidgetId, views);
          }
        } finally {
          if (pendingResult != null) {
            try { pendingResult.finish(); } catch (Exception ignored) {}
          }
        }
      }
    });
  }

  private static String getMode(Context context) {
    SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
    String mode = prefs.getString(KEY_MODE, MODE_AUTO);
    return MODE_RANDOM.equals(mode) ? MODE_RANDOM : MODE_AUTO;
  }

  private static RemoteViews buildRemoteViews(Context context, WidgetContent content, String mode, boolean isRefreshing) {
    return buildRemoteViews(context, content, mode, isRefreshing, false);
  }

  private static RemoteViews buildRemoteViews(Context context, WidgetContent content, String mode, boolean isRefreshing, boolean offlineFallback) {
    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_backup_rewind);

    String modeLabel = MODE_RANDOM.equals(mode) ? "Random" : "Today";
    views.setTextViewText(R.id.widget_mode_pill, modeLabel);

    String deepLink = "phonebackup://memories";
    if (content != null && content.bitmap != null) {
      views.setImageViewBitmap(R.id.widget_thumbnail, content.bitmap);
      views.setTextViewText(R.id.widget_label, content.label);
      String sub = isRefreshing
        ? "Loading next..."
        : (offlineFallback ? "Offline · tap refresh" : content.subtitle);
      views.setTextViewText(R.id.widget_subtitle, sub);
      if (content.deepLink != null && content.deepLink.length() > 0) {
        deepLink = content.deepLink;
      }
    } else {
      views.setImageViewResource(R.id.widget_thumbnail, R.mipmap.ic_launcher);
      views.setTextViewText(R.id.widget_label, isRefreshing ? "Refreshing..." : "Memories & Roulette");
      views.setTextViewText(
        R.id.widget_subtitle,
        isRefreshing ? "Fetching photo..." : (offlineFallback ? "Offline · tap refresh" : "Tap refresh to load")
      );
      deepLink = MODE_RANDOM.equals(mode) ? "phonebackup://roulette" : "phonebackup://memories";
    }

    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      flags |= PendingIntent.FLAG_IMMUTABLE;
    }

    // Tap photo -> deep-link straight to Memories / Flashback / Roulette
    Intent openIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(deepLink));
    openIntent.setPackage(context.getPackageName());
    openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent openPending = PendingIntent.getActivity(context, REQ_OPEN, openIntent, flags);
    views.setOnClickPendingIntent(R.id.widget_thumbnail, openPending);
    views.setOnClickPendingIntent(R.id.widget_label_wrap, openPending);

    // Tap refresh icon -> fetch a different photo without opening the app
    Intent refreshIntent = new Intent(context, BackupWidgetProvider.class);
    refreshIntent.setAction(ACTION_REFRESH);
    PendingIntent refreshPending = PendingIntent.getBroadcast(context, REQ_REFRESH, refreshIntent, flags);
    views.setOnClickPendingIntent(R.id.widget_refresh_btn, refreshPending);

    // Tap mode pill -> toggle Today (smart fallback) <-> Random (Roulette)
    Intent modeIntent = new Intent(context, BackupWidgetProvider.class);
    modeIntent.setAction(ACTION_TOGGLE_MODE);
    PendingIntent modePending = PendingIntent.getBroadcast(context, REQ_TOGGLE_MODE, modeIntent, flags);
    views.setOnClickPendingIntent(R.id.widget_mode_pill, modePending);

    return views;
  }

  private static class WidgetContent {
    Bitmap bitmap;
    String label;
    String subtitle;
    String deepLink;
    String relativePath;
    String source;
    String sourceType;
    String sourceId;
    String sourceLabel;
    long size;
    long captureTime;
    boolean isVideo;
    int year;
    int yearsAgo;
  }

  private static WidgetContent fetchWidgetContent(Context context, String mode, boolean forceNew) {
    try {
      SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      String ip = prefs.getString(BackupWidgetModule.KEY_SERVER_IP, null);
      int port = prefs.getInt(BackupWidgetModule.KEY_SERVER_PORT, 8000);
      String token = prefs.getString(BackupWidgetModule.KEY_TOKEN, "");
      String deviceId = prefs.getString(BackupWidgetModule.KEY_DEVICE_ID, null);
      String lastPath = prefs.getString(KEY_LAST_PATH, "");

      if (ip == null || ip.length() == 0 || deviceId == null || deviceId.length() == 0) {
        return null;
      }

      String baseUrl = buildBaseUrl(ip, port);
      String encodedDeviceId = encodeQueryParam(deviceId);
      String encodedToken = encodeQueryParam(token);

      if (MODE_AUTO.equals(mode)) {
        WidgetContent today = fetchTodayContent(baseUrl, encodedDeviceId, encodedToken, lastPath, forceNew);
        if (today != null) return today;

        WidgetContent flashback = fetchFlashbackContent(baseUrl, encodedDeviceId, encodedToken, lastPath);
        if (flashback != null) return flashback;

        return fetchRouletteContent(baseUrl, encodedDeviceId, encodedToken, lastPath);
      } else {
        WidgetContent roulette = fetchRouletteContent(baseUrl, encodedDeviceId, encodedToken, lastPath);
        if (roulette != null) return roulette;

        return fetchFlashbackContent(baseUrl, encodedDeviceId, encodedToken, lastPath);
      }
    } catch (Exception exception) {
      return null;
    }
  }

  private static WidgetContent fetchTodayContent(
    String baseUrl,
    String encodedDeviceId,
    String encodedToken,
    String lastPath,
    boolean forceNew
  ) {
    try {
      Calendar cal = Calendar.getInstance();
      String localDate = String.format(
        Locale.US,
        "%04d-%02d-%02d",
        cal.get(Calendar.YEAR),
        cal.get(Calendar.MONTH) + 1,
        cal.get(Calendar.DAY_OF_MONTH)
      );
      int tzOffsetMinutes = cal.get(Calendar.ZONE_OFFSET) + cal.get(Calendar.DST_OFFSET);
      int jsTzOffsetMinutes = -(tzOffsetMinutes / 60000);
      String todayUrl = baseUrl + "/memories/today?device_id=" + encodedDeviceId
        + "&token=" + encodedToken
        + "&local_date=" + URLEncoder.encode(localDate, "UTF-8")
        + "&tz_offset_minutes=" + jsTzOffsetMinutes;

      String json = httpGetString(todayUrl);
      if (json == null) return null;

      JSONObject root = new JSONObject(json);
      JSONArray groups = root.optJSONArray("groups");
      if (groups == null || groups.length() == 0) return null;

      List<JSONObject> candidates = new ArrayList<>();
      List<Integer> yearsAgoByCandidate = new ArrayList<>();
      for (int i = 0; i < groups.length(); i++) {
        JSONObject group = groups.getJSONObject(i);
        int yearsAgo = group.optInt("years_ago", 0);
        JSONArray items = group.optJSONArray("items");
        if (items == null) continue;
        for (int j = 0; j < items.length(); j++) {
          candidates.add(items.getJSONObject(j));
          yearsAgoByCandidate.add(yearsAgo);
        }
      }

      if (candidates.isEmpty()) return null;

      // On manual refresh when only 1 On-This-Day item exists, return null so
      // caller falls through to Flashback / Roulette and visibly changes photo.
      if (forceNew && candidates.size() == 1) {
        String onlyPath = candidates.get(0).optString("relative_path", "");
        if (onlyPath.equals(lastPath)) {
          return null;
        }
      }

      Random random = new Random();
      int pick = random.nextInt(candidates.size());
      if (candidates.size() > 1 && lastPath != null && lastPath.length() > 0) {
        for (int tries = 0; tries < 5; tries++) {
          String p = candidates.get(pick).optString("relative_path", "");
          if (!p.equals(lastPath)) break;
          pick = random.nextInt(candidates.size());
        }
      }

      JSONObject item = candidates.get(pick);
      int yearsAgo = yearsAgoByCandidate.get(pick);
      String label = yearsAgo <= 0 ? "Today's memory" : (yearsAgo + (yearsAgo == 1 ? " year ago" : " years ago"));
      return buildContentFromItem(baseUrl, encodedDeviceId, encodedToken, item, label, "today", "phonebackup://memories");
    } catch (Exception ignored) {
      return null;
    }
  }

  private static WidgetContent fetchFlashbackContent(
    String baseUrl,
    String encodedDeviceId,
    String encodedToken,
    String lastPath
  ) {
    try {
      Calendar cal = Calendar.getInstance();
      String localDate = String.format(
        Locale.US,
        "%04d-%02d-%02d",
        cal.get(Calendar.YEAR),
        cal.get(Calendar.MONTH) + 1,
        cal.get(Calendar.DAY_OF_MONTH)
      );
      int tzOffsetMinutes = cal.get(Calendar.ZONE_OFFSET) + cal.get(Calendar.DST_OFFSET);
      int jsTzOffsetMinutes = -(tzOffsetMinutes / 60000);
      String url = baseUrl + "/memories/flashback?device_id=" + encodedDeviceId
        + "&token=" + encodedToken
        + "&local_date=" + URLEncoder.encode(localDate, "UTF-8")
        + "&tz_offset_minutes=" + jsTzOffsetMinutes;

      JSONObject item = null;
      for (int attempt = 0; attempt < 3; attempt++) {
        String json = httpGetString(url);
        if (json == null || "null".equals(json.trim())) break;
        JSONObject candidate = new JSONObject(json);
        String rel = candidate.optString("relative_path", "");
        if (rel.length() == 0) break;
        item = candidate;
        if (!rel.equals(lastPath)) break;
      }
      if (item == null) return null;

      int yearsAgo = item.optInt("years_ago", 0);
      String label = yearsAgo > 0
        ? ("Flashback · " + yearsAgo + (yearsAgo == 1 ? " yr ago" : " yrs ago"))
        : "Flashback";
      return buildContentFromItem(baseUrl, encodedDeviceId, encodedToken, item, label, "flashback", "phonebackup://memories?flashback=1");
    } catch (Exception ignored) {
      return null;
    }
  }

  private static WidgetContent fetchRouletteContent(
    String baseUrl,
    String encodedDeviceId,
    String encodedToken,
    String lastPath
  ) {
    try {
      String url = baseUrl + "/memories/roulette?device_id=" + encodedDeviceId
        + "&token=" + encodedToken
        + "&media_type=all";

      JSONObject item = null;
      for (int attempt = 0; attempt < 3; attempt++) {
        String json = httpGetString(url);
        if (json == null || "null".equals(json.trim())) break;
        JSONObject candidate = new JSONObject(json);
        String rel = candidate.optString("relative_path", "");
        if (rel.length() == 0) break;
        item = candidate;
        if (!rel.equals(lastPath)) break;
      }
      if (item == null) return null;

      int year = item.optInt("year", 0);
      String label = year > 0 ? ("Roulette · " + year) : "Roulette";
      return buildContentFromItem(baseUrl, encodedDeviceId, encodedToken, item, label, "roulette", "phonebackup://roulette");
    } catch (Exception ignored) {
      return null;
    }
  }

  private static WidgetContent buildContentFromItem(
    String baseUrl,
    String encodedDeviceId,
    String encodedToken,
    JSONObject item,
    String label,
    String source,
    String deepLink
  ) {
    try {
      String relativePath = item.isNull("relative_path") ? null : item.optString("relative_path", null);
      if (relativePath == null || relativePath.length() == 0) return null;

      boolean isVideo = item.optBoolean("is_video", false);
      String sourceType = item.optString("source_type", "phone");
      String sourceId = item.optString("source_id", "");

      String encodedPath = encodeQueryParam(relativePath);
      String thumbUrl;
      String downloadUrl;
      if ("shared".equals(sourceType)) {
        String encodedSourceId = encodeQueryParam(sourceId);
        thumbUrl = baseUrl + "/shared/" + encodedSourceId + "/thumbnail"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
        downloadUrl = baseUrl + "/shared/" + encodedSourceId + "/download"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
      } else {
        thumbUrl = baseUrl + "/files/thumbnail"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
        downloadUrl = baseUrl + "/files/download"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
      }

      Bitmap bitmap = httpGetBitmap(thumbUrl);
      if (bitmap == null && !isVideo) {
        bitmap = httpGetBitmap(downloadUrl);
      }
      if (bitmap == null) return null;

      String subtitle = formatCaptureDate(item.optLong("capture_time", 0L), isVideo);
      String sourceLabel = item.optString("source_label", "");
      long size = item.optLong("size", 0L);
      long captureTime = item.optLong("capture_time", 0L);
      int year = item.optInt("year", 0);
      int yearsAgo = item.optInt("years_ago", 0);
      if (year <= 0 && captureTime > 0) {
        long ms = captureTime > 100000000000L ? captureTime : captureTime * 1000L;
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(ms);
        year = c.get(Calendar.YEAR);
      }

      String exactDeepLink = buildItemDeepLink(
        source,
        deepLink,
        relativePath,
        sourceType,
        sourceId,
        sourceLabel,
        size,
        captureTime,
        isVideo,
        year,
        yearsAgo
      );

      WidgetContent content = new WidgetContent();
      content.bitmap = bitmap;
      content.label = label;
      content.subtitle = subtitle;
      content.deepLink = exactDeepLink;
      content.relativePath = relativePath;
      content.source = source;
      content.sourceType = sourceType;
      content.sourceId = sourceId;
      content.sourceLabel = sourceLabel;
      content.size = size;
      content.captureTime = captureTime;
      content.isVideo = isVideo;
      content.year = year;
      content.yearsAgo = yearsAgo;
      return content;
    } catch (Exception ignored) {
      return null;
    }
  }

  static String buildItemDeepLink(
    String source,
    String baseLink,
    String relativePath,
    String sourceType,
    String sourceId,
    String sourceLabel,
    long size,
    long captureTime,
    boolean isVideo,
    int year,
    int yearsAgo
  ) {
    if (relativePath == null || relativePath.length() == 0) {
      return baseLink;
    }
    StringBuilder sb = new StringBuilder();
    if ("roulette".equals(source)) {
      sb.append("phonebackup://roulette?");
    } else if ("today".equals(source)) {
      sb.append("phonebackup://memories?today=1&");
    } else {
      sb.append("phonebackup://memories?flashback=1&");
    }
    sb.append("relative_path=").append(encodeQueryParam(relativePath));
    sb.append("&source_type=").append(encodeQueryParam(sourceType == null ? "phone" : sourceType));
    sb.append("&source_id=").append(encodeQueryParam(sourceId == null ? "" : sourceId));
    sb.append("&source_label=").append(encodeQueryParam(sourceLabel == null ? "" : sourceLabel));
    sb.append("&size=").append(Math.max(0L, size));
    sb.append("&capture_time=").append(Math.max(0L, captureTime));
    sb.append("&is_video=").append(isVideo ? "1" : "0");
    if (year > 0) sb.append("&year=").append(year);
    if (yearsAgo > 0) sb.append("&years_ago=").append(yearsAgo);
    return sb.toString();
  }

  private static String formatCaptureDate(long epochSeconds, boolean isVideo) {
    String prefix = isVideo ? "▶ Video" : "Photo";
    if (epochSeconds <= 0) return prefix;
    try {
      long ms = epochSeconds > 100000000000L ? epochSeconds : epochSeconds * 1000L;
      String dateStr = new SimpleDateFormat("MMM d, yyyy", Locale.US).format(new Date(ms));
      return (isVideo ? "▶ " : "") + dateStr;
    } catch (Exception ignored) {
      return prefix;
    }
  }

  private static void saveCachedContent(Context context, WidgetContent content) {
    try {
      SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      prefs.edit()
        .putString(KEY_LAST_PATH, content.relativePath == null ? "" : content.relativePath)
        .putString(KEY_LAST_LABEL, content.label == null ? "" : content.label)
        .putString(KEY_LAST_SUBTITLE, content.subtitle == null ? "" : content.subtitle)
        .putString(KEY_LAST_DEEPLINK, content.deepLink == null ? "phonebackup://memories" : content.deepLink)
        .putString(KEY_LAST_SOURCE, content.source == null ? "today" : content.source)
        .putString(KEY_LAST_SOURCE_TYPE, content.sourceType == null ? "phone" : content.sourceType)
        .putString(KEY_LAST_SOURCE_ID, content.sourceId == null ? "" : content.sourceId)
        .putString(KEY_LAST_SOURCE_LABEL, content.sourceLabel == null ? "" : content.sourceLabel)
        .putLong(KEY_LAST_SIZE, Math.max(0L, content.size))
        .putLong(KEY_LAST_CAPTURE_TIME, Math.max(0L, content.captureTime))
        .putBoolean(KEY_LAST_IS_VIDEO, content.isVideo)
        .putInt(KEY_LAST_YEAR, content.year)
        .putInt(KEY_LAST_YEARS_AGO, content.yearsAgo)
        .putString(KEY_LAST_DAY, todayKey())
        .apply();
      if (content.bitmap != null) {
        File cacheFile = new File(context.getCacheDir(), CACHE_FILE);
        FileOutputStream fos = null;
        try {
          fos = new FileOutputStream(cacheFile);
          content.bitmap.compress(Bitmap.CompressFormat.JPEG, 82, fos);
        } finally {
          if (fos != null) try { fos.close(); } catch (Exception ignored) {}
        }
      }
    } catch (Exception ignored) {}
  }

  private static WidgetContent loadCachedContent(Context context) {
    try {
      File cacheFile = new File(context.getCacheDir(), CACHE_FILE);
      if (!cacheFile.exists()) return null;
      BitmapFactory.Options opts = new BitmapFactory.Options();
      opts.inPreferredConfig = Bitmap.Config.RGB_565;
      Bitmap bitmap = BitmapFactory.decodeFile(cacheFile.getAbsolutePath(), opts);
      if (bitmap == null) return null;

      SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      WidgetContent content = new WidgetContent();
      content.bitmap = bitmap;
      content.label = prefs.getString(KEY_LAST_LABEL, "Memories");
      content.subtitle = prefs.getString(KEY_LAST_SUBTITLE, "Tap to open");
      content.relativePath = prefs.getString(KEY_LAST_PATH, "");
      content.source = prefs.getString(KEY_LAST_SOURCE, "today");
      content.sourceType = prefs.getString(KEY_LAST_SOURCE_TYPE, "phone");
      content.sourceId = prefs.getString(KEY_LAST_SOURCE_ID, "");
      content.sourceLabel = prefs.getString(KEY_LAST_SOURCE_LABEL, "");
      content.size = prefs.getLong(KEY_LAST_SIZE, 0L);
      content.captureTime = prefs.getLong(KEY_LAST_CAPTURE_TIME, 0L);
      content.isVideo = prefs.getBoolean(KEY_LAST_IS_VIDEO, false);
      content.year = prefs.getInt(KEY_LAST_YEAR, 0);
      content.yearsAgo = prefs.getInt(KEY_LAST_YEARS_AGO, 0);
      String storedLink = prefs.getString(KEY_LAST_DEEPLINK, "phonebackup://memories");
      if (content.relativePath != null && content.relativePath.length() > 0 && !storedLink.contains("relative_path=")) {
        content.deepLink = buildItemDeepLink(
          content.source,
          storedLink,
          content.relativePath,
          content.sourceType,
          content.sourceId,
          content.sourceLabel,
          content.size,
          content.captureTime,
          content.isVideo,
          content.year,
          content.yearsAgo
        );
      } else {
        content.deepLink = storedLink;
      }
      return content;
    } catch (Exception ignored) {
      return null;
    }
  }

  static String httpGetString(String urlString) {
    HttpURLConnection connection = null;
    InputStream inputStream = null;
    try {
      URL url = new URL(urlString);
      connection = (HttpURLConnection) url.openConnection();
      connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
      connection.setReadTimeout(READ_TIMEOUT_MS);
      connection.setRequestMethod("GET");
      int status = connection.getResponseCode();
      if (status != 200) {
        return null;
      }
      inputStream = connection.getInputStream();
      ByteArrayOutputStream buffer = new ByteArrayOutputStream();
      byte[] chunk = new byte[4096];
      int totalRead = 0;
      int bytesRead;
      while ((bytesRead = inputStream.read(chunk)) != -1) {
        totalRead += bytesRead;
        if (totalRead > MAX_JSON_BYTES) {
          return null;
        }
        buffer.write(chunk, 0, bytesRead);
      }
      return buffer.toString("UTF-8");
    } catch (Exception exception) {
      return null;
    } finally {
      if (inputStream != null) {
        try { inputStream.close(); } catch (Exception ignored) {}
      }
      if (connection != null) {
        connection.disconnect();
      }
    }
  }

  static Bitmap httpGetBitmap(String urlString) {
    HttpURLConnection connection = null;
    InputStream inputStream = null;
    try {
      URL url = new URL(urlString);
      connection = (HttpURLConnection) url.openConnection();
      connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
      connection.setReadTimeout(READ_TIMEOUT_MS);
      connection.setRequestMethod("GET");
      int status = connection.getResponseCode();
      if (status != 200) {
        return null;
      }
      inputStream = connection.getInputStream();
      ByteArrayOutputStream buffer = new ByteArrayOutputStream();
      byte[] chunk = new byte[8192];
      int totalRead = 0;
      int bytesRead;
      while ((bytesRead = inputStream.read(chunk)) != -1) {
        totalRead += bytesRead;
        if (totalRead > MAX_IMAGE_BYTES) {
          return null;
        }
        buffer.write(chunk, 0, bytesRead);
      }
      byte[] bytes = buffer.toByteArray();

      BitmapFactory.Options boundsOptions = new BitmapFactory.Options();
      boundsOptions.inJustDecodeBounds = true;
      BitmapFactory.decodeByteArray(bytes, 0, bytes.length, boundsOptions);

      int sampleSize = calculateInSampleSize(boundsOptions, MAX_THUMBNAIL_PX, MAX_THUMBNAIL_PX);
      BitmapFactory.Options decodeOptions = new BitmapFactory.Options();
      decodeOptions.inSampleSize = sampleSize;
      decodeOptions.inPreferredConfig = Bitmap.Config.RGB_565;
      Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decodeOptions);
      if (decoded == null) return null;
      return scaleDownIfNeeded(decoded, MAX_THUMBNAIL_PX);
    } catch (Exception exception) {
      return null;
    } finally {
      if (inputStream != null) {
        try { inputStream.close(); } catch (Exception ignored) {}
      }
      if (connection != null) {
        connection.disconnect();
      }
    }
  }

  private static Bitmap scaleDownIfNeeded(Bitmap src, int maxEdge) {
    int w = src.getWidth();
    int h = src.getHeight();
    if (w <= maxEdge && h <= maxEdge) return src;
    float scale = Math.min((float) maxEdge / w, (float) maxEdge / h);
    int nw = Math.max(1, Math.round(w * scale));
    int nh = Math.max(1, Math.round(h * scale));
    Bitmap scaled = Bitmap.createScaledBitmap(src, nw, nh, true);
    if (scaled != src) {
      src.recycle();
    }
    return scaled;
  }

  private static int calculateInSampleSize(BitmapFactory.Options options, int reqWidth, int reqHeight) {
    int height = options.outHeight;
    int width = options.outWidth;
    int inSampleSize = 1;
    if (height > reqHeight || width > reqWidth) {
      int halfHeight = height / 2;
      int halfWidth = width / 2;
      while ((halfHeight / inSampleSize) >= reqHeight && (halfWidth / inSampleSize) >= reqWidth) {
        inSampleSize *= 2;
      }
    }
    return inSampleSize;
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'QuizWidgetProvider.java',
    `package ${packageName};

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.net.URLEncoder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class QuizWidgetProvider extends AppWidgetProvider {
  public static final String ACTION_QUIZ_ANSWER = "${packageName}.ACTION_QUIZ_ANSWER";
  public static final String ACTION_QUIZ_NEXT = "${packageName}.ACTION_QUIZ_NEXT";
  public static final String EXTRA_ANSWER_YEAR = "answer_year";
  public static final String EXTRA_QUESTION_PATH = "question_path";

  private static final String KEY_STATE = "quiz_widget_state";
  private static final String KEY_LAST_PATH = "quiz_widget_last_path";
  private static final String KEY_SOURCE_TYPE = "quiz_widget_source_type";
  private static final String KEY_SOURCE_ID = "quiz_widget_source_id";
  private static final String KEY_CAPTURE_TIME = "quiz_widget_capture_time";
  private static final String KEY_CORRECT_YEAR = "quiz_widget_correct_year";
  private static final String KEY_SELECTED_YEAR = "quiz_widget_selected_year";
  private static final String KEY_OPT_PREFIX = "quiz_widget_opt_";
  private static final String KEY_STREAK = "quiz_widget_streak";
  private static final String KEY_BEST_STREAK = "quiz_widget_best_streak";
  private static final String CACHE_FILE = "quiz_widget_thumb.jpg";

  private static final int[] OPTION_VIEW_IDS = new int[] {
    R.id.quiz_opt_0,
    R.id.quiz_opt_1,
    R.id.quiz_opt_2,
    R.id.quiz_opt_3
  };

  private static final int COLOR_MUTED = Color.parseColor("#94A3B8");
  private static final int COLOR_CORRECT = Color.parseColor("#34D399");
  private static final int COLOR_WRONG = Color.parseColor("#F87171");
  private static final int COLOR_TEXT = Color.parseColor("#FFFFFF");
  private static final int COLOR_TEXT_DIM = Color.parseColor("#64748B");

  private static final int REQ_OPEN_QUIZ = 2000;
  private static final int REQ_NEXT = 2001;
  private static final int REQ_OPTION_BASE = 2010;

  private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

  @Override
  public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
    final PendingResult pendingResult = goAsync();
    updateWidgetsInternal(context.getApplicationContext(), appWidgetManager, appWidgetIds, false, pendingResult);
  }

  static void resetForServerChange(Context context) {
    try {
      SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      SharedPreferences.Editor editor = prefs.edit();
      editor.remove(KEY_STATE)
        .remove(KEY_LAST_PATH)
        .remove(KEY_SOURCE_TYPE)
        .remove(KEY_SOURCE_ID)
        .remove(KEY_CAPTURE_TIME)
        .remove(KEY_CORRECT_YEAR)
        .remove(KEY_SELECTED_YEAR);
      for (int i = 0; i < 4; i++) {
        editor.remove(KEY_OPT_PREFIX + i);
      }
      editor.apply();
      File cacheFile = new File(context.getCacheDir(), CACHE_FILE);
      if (cacheFile.exists()) {
        //noinspection ResultOfMethodCallIgnored
        cacheFile.delete();
      }
    } catch (Exception ignored) {}
  }

  @Override
  public void onReceive(Context context, Intent intent) {
    super.onReceive(context, intent);
    if (intent == null || intent.getAction() == null) return;
    String action = intent.getAction();
    final Context appContext = context.getApplicationContext();
    final AppWidgetManager manager = AppWidgetManager.getInstance(appContext);
    final int[] ids = manager.getAppWidgetIds(new ComponentName(appContext, QuizWidgetProvider.class));
    if (ids == null || ids.length == 0) return;

    if (ACTION_QUIZ_ANSWER.equals(action)) {
      final int chosenYear = intent.getIntExtra(EXTRA_ANSWER_YEAR, -1);
      final String questionPath = intent.getStringExtra(EXTRA_QUESTION_PATH);
      final PendingResult pendingResult = goAsync();
      EXECUTOR.execute(new Runnable() {
        @Override
        public void run() {
          try {
            handleAnswer(appContext, manager, ids, chosenYear, questionPath);
          } finally {
            try { pendingResult.finish(); } catch (Exception ignored) {}
          }
        }
      });
    } else if (ACTION_QUIZ_NEXT.equals(action)) {
      // Show subtle loading hint immediately without blanking out current photo
      QuizState current = loadState(appContext);
      for (int id : ids) {
        RemoteViews views = buildRemoteViews(appContext, current, true, false);
        manager.updateAppWidget(id, views);
      }
      final PendingResult pendingResult = goAsync();
      updateWidgetsInternal(appContext, manager, ids, true, pendingResult);
    }
  }

  public static void updateWidgets(Context context, final AppWidgetManager appWidgetManager, final int[] appWidgetIds, final boolean forceNew) {
    updateWidgetsInternal(context.getApplicationContext(), appWidgetManager, appWidgetIds, forceNew, null);
  }

  private static void handleAnswer(Context context, AppWidgetManager manager, int[] ids, int chosenYear, String questionPath) {
    SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
    String state = prefs.getString(KEY_STATE, "empty");
    if (!"question".equals(state) || chosenYear <= 0) {
      return;
    }

    // Ignore stale button taps from a question that was just replaced
    String activePath = prefs.getString(KEY_LAST_PATH, "");
    if (questionPath != null && questionPath.length() > 0 && !questionPath.equals(activePath)) {
      return;
    }

    int correctYear = prefs.getInt(KEY_CORRECT_YEAR, -1);
    int streak = prefs.getInt(KEY_STREAK, 0);
    int best = prefs.getInt(KEY_BEST_STREAK, 0);

    if (chosenYear == correctYear) {
      streak += 1;
      if (streak > best) best = streak;
    } else {
      streak = 0;
    }

    prefs.edit()
      .putString(KEY_STATE, "answered")
      .putInt(KEY_SELECTED_YEAR, chosenYear)
      .putInt(KEY_STREAK, streak)
      .putInt(KEY_BEST_STREAK, best)
      .apply();

    QuizState updated = loadState(context);
    for (int id : ids) {
      RemoteViews views = buildRemoteViews(context, updated, false, false);
      manager.updateAppWidget(id, views);
    }
  }

  private static void updateWidgetsInternal(
    final Context appContext,
    final AppWidgetManager appWidgetManager,
    final int[] appWidgetIds,
    final boolean forceNew,
    final PendingResult pendingResult
  ) {
    EXECUTOR.execute(new Runnable() {
      @Override
      public void run() {
        try {
          QuizState existing = loadState(appContext);
          // Preserve an unanswered question across passive onUpdate / sync refreshes
          if (!forceNew && "question".equals(existing.state) && existing.bitmap != null && existing.options[0] > 0) {
            for (int id : appWidgetIds) {
              RemoteViews views = buildRemoteViews(appContext, existing, false, false);
              appWidgetManager.updateAppWidget(id, views);
            }
            return;
          }

          boolean fetched = fetchNextQuestion(appContext);
          QuizState state = loadState(appContext);
          boolean offlineFallback = forceNew && !fetched;
          if (!fetched && (state.bitmap == null || state.options[0] <= 0)) {
            state.state = "empty";
          }
          for (int id : appWidgetIds) {
            RemoteViews views = buildRemoteViews(appContext, state, false, offlineFallback);
            appWidgetManager.updateAppWidget(id, views);
          }
        } finally {
          if (pendingResult != null) {
            try { pendingResult.finish(); } catch (Exception ignored) {}
          }
        }
      }
    });
  }

  private static class QuizState {
    String state = "empty";
    String lastPath = "";
    String sourceType = "phone";
    String sourceId = "";
    long captureTime = 0L;
    int correctYear = -1;
    int selectedYear = -1;
    int[] options = new int[4];
    int streak = 0;
    int bestStreak = 0;
    Bitmap bitmap;
  }

  private static QuizState loadState(Context context) {
    SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
    QuizState s = new QuizState();
    s.state = prefs.getString(KEY_STATE, "empty");
    s.lastPath = prefs.getString(KEY_LAST_PATH, "");
    s.sourceType = prefs.getString(KEY_SOURCE_TYPE, "phone");
    s.sourceId = prefs.getString(KEY_SOURCE_ID, "");
    s.captureTime = prefs.getLong(KEY_CAPTURE_TIME, 0L);
    s.correctYear = prefs.getInt(KEY_CORRECT_YEAR, -1);
    s.selectedYear = prefs.getInt(KEY_SELECTED_YEAR, -1);
    for (int i = 0; i < 4; i++) {
      s.options[i] = prefs.getInt(KEY_OPT_PREFIX + i, 0);
    }
    s.streak = prefs.getInt(KEY_STREAK, 0);
    s.bestStreak = prefs.getInt(KEY_BEST_STREAK, 0);

    try {
      File cacheFile = new File(context.getCacheDir(), CACHE_FILE);
      if (cacheFile.exists()) {
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inPreferredConfig = Bitmap.Config.RGB_565;
        s.bitmap = BitmapFactory.decodeFile(cacheFile.getAbsolutePath(), opts);
      }
    } catch (Exception ignored) {}
    return s;
  }

  private static boolean fetchNextQuestion(Context context) {
    try {
      SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      String ip = prefs.getString(BackupWidgetModule.KEY_SERVER_IP, null);
      int port = prefs.getInt(BackupWidgetModule.KEY_SERVER_PORT, 8000);
      String token = prefs.getString(BackupWidgetModule.KEY_TOKEN, "");
      String deviceId = prefs.getString(BackupWidgetModule.KEY_DEVICE_ID, null);
      String lastPath = prefs.getString(KEY_LAST_PATH, "");

      if (ip == null || ip.length() == 0 || deviceId == null || deviceId.length() == 0) {
        return false;
      }

      String baseUrl = BackupWidgetProvider.buildBaseUrl(ip, port);
      String encodedDeviceId = BackupWidgetProvider.encodeQueryParam(deviceId);
      String encodedToken = BackupWidgetProvider.encodeQueryParam(token);
      String quizUrl = baseUrl + "/memories/quiz?device_id=" + encodedDeviceId
        + "&token=" + encodedToken
        + "&count=1&media_type=photo";

      JSONObject item = null;
      for (int attempt = 0; attempt < 3; attempt++) {
        String json = BackupWidgetProvider.httpGetString(quizUrl);
        if (json == null) break;
        JSONObject root = new JSONObject(json);
        JSONArray items = root.optJSONArray("items");
        if (items == null || items.length() == 0) break;
        JSONObject candidate = items.getJSONObject(0);
        String rel = candidate.optString("relative_path", "");
        if (rel.length() == 0) break;
        item = candidate;
        if (!rel.equals(lastPath)) break;
      }
      if (item == null) return false;

      String relativePath = item.optString("relative_path", "");
      String sourceType = item.optString("source_type", "phone");
      String sourceId = item.optString("source_id", "");
      long captureTime = item.optLong("capture_time", 0L);
      int correctYear = item.optInt("correct_year", -1);
      JSONArray optionsArr = item.optJSONArray("options");
      if (correctYear <= 0 || optionsArr == null || optionsArr.length() < 4) {
        return false;
      }

      String encodedPath = BackupWidgetProvider.encodeQueryParam(relativePath);
      String thumbUrl;
      String downloadUrl;
      if ("shared".equals(sourceType)) {
        String encodedSourceId = BackupWidgetProvider.encodeQueryParam(sourceId);
        thumbUrl = baseUrl + "/shared/" + encodedSourceId + "/thumbnail"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
        downloadUrl = baseUrl + "/shared/" + encodedSourceId + "/download"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
      } else {
        thumbUrl = baseUrl + "/files/thumbnail"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
        downloadUrl = baseUrl + "/files/download"
          + "?relative_path=" + encodedPath + "&device_id=" + encodedDeviceId + "&token=" + encodedToken;
      }

      Bitmap bitmap = BackupWidgetProvider.httpGetBitmap(thumbUrl);
      if (bitmap == null) {
        bitmap = BackupWidgetProvider.httpGetBitmap(downloadUrl);
      }
      if (bitmap == null) return false;

      File cacheFile = new File(context.getCacheDir(), CACHE_FILE);
      FileOutputStream fos = null;
      try {
        fos = new FileOutputStream(cacheFile);
        bitmap.compress(Bitmap.CompressFormat.JPEG, 82, fos);
      } finally {
        if (fos != null) try { fos.close(); } catch (Exception ignored) {}
      }

      SharedPreferences.Editor editor = prefs.edit();
      editor.putString(KEY_STATE, "question");
      editor.putString(KEY_LAST_PATH, relativePath);
      editor.putString(KEY_SOURCE_TYPE, sourceType);
      editor.putString(KEY_SOURCE_ID, sourceId);
      editor.putLong(KEY_CAPTURE_TIME, Math.max(0L, captureTime));
      editor.putInt(KEY_CORRECT_YEAR, correctYear);
      editor.putInt(KEY_SELECTED_YEAR, -1);
      for (int i = 0; i < 4; i++) {
        editor.putInt(KEY_OPT_PREFIX + i, optionsArr.optInt(i, 0));
      }
      editor.apply();
      return true;
    } catch (Exception ignored) {
      return false;
    }
  }

  private static RemoteViews buildRemoteViews(Context context, QuizState s, boolean isLoading, boolean offlineFallback) {
    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_quiz);

    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      flags |= PendingIntent.FLAG_IMMUTABLE;
    }

    boolean answered = "answered".equals(s.state);
    boolean hasQuestion = ("question".equals(s.state) || answered) && s.options[0] > 0;

    // Tap photo -> open full Quiz screen on the exact photo/state shown on the widget
    String quizDeepLink = "phonebackup://quiz";
    if (hasQuestion && s.lastPath != null && s.lastPath.length() > 0 && s.correctYear > 0) {
      StringBuilder optsSb = new StringBuilder();
      for (int i = 0; i < 4; i++) {
        if (s.options[i] > 0) {
          if (optsSb.length() > 0) optsSb.append(",");
          optsSb.append(s.options[i]);
        }
      }
      quizDeepLink = "phonebackup://quiz"
        + "?relative_path=" + BackupWidgetProvider.encodeQueryParam(s.lastPath)
        + "&source_type=" + BackupWidgetProvider.encodeQueryParam(s.sourceType == null ? "phone" : s.sourceType)
        + "&source_id=" + BackupWidgetProvider.encodeQueryParam(s.sourceId == null ? "" : s.sourceId)
        + "&correct_year=" + s.correctYear
        + "&options=" + BackupWidgetProvider.encodeQueryParam(optsSb.toString())
        + "&state=" + (answered ? "answered" : "question")
        + "&selected_year=" + (answered && s.selectedYear > 0 ? s.selectedYear : 0)
        + "&capture_time=" + Math.max(0L, s.captureTime)
        + "&streak=" + Math.max(0, s.streak)
        + "&best_streak=" + Math.max(0, s.bestStreak);
    }
    Intent openIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(quizDeepLink));
    openIntent.setPackage(context.getPackageName());
    openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent openPending = PendingIntent.getActivity(context, REQ_OPEN_QUIZ, openIntent, flags);
    views.setOnClickPendingIntent(R.id.quiz_photo, openPending);

    // Tap Next -> load next photo
    Intent nextIntent = new Intent(context, QuizWidgetProvider.class);
    nextIntent.setAction(ACTION_QUIZ_NEXT);
    PendingIntent nextPending = PendingIntent.getBroadcast(context, REQ_NEXT, nextIntent, flags);
    views.setOnClickPendingIntent(R.id.quiz_next_btn, nextPending);

    if (s.streak > 0) {
      views.setViewVisibility(R.id.quiz_streak_badge, View.VISIBLE);
      views.setTextViewText(R.id.quiz_streak_badge, "Streak " + s.streak);
    } else {
      views.setViewVisibility(R.id.quiz_streak_badge, View.GONE);
    }

    if (s.bitmap != null) {
      views.setImageViewBitmap(R.id.quiz_photo, s.bitmap);
    } else {
      views.setImageViewResource(R.id.quiz_photo, R.mipmap.ic_launcher);
    }

    if (isLoading) {
      views.setTextViewText(R.id.quiz_status, "Loading next photo...");
      views.setTextColor(R.id.quiz_status, COLOR_MUTED);
    } else if (offlineFallback) {
      views.setTextViewText(R.id.quiz_status, "Offline · tap Next");
      views.setTextColor(R.id.quiz_status, COLOR_WRONG);
    } else if (!hasQuestion) {
      views.setTextViewText(R.id.quiz_status, "Tap Next to start");
      views.setTextColor(R.id.quiz_status, COLOR_MUTED);
    } else if (answered) {
      boolean isCorrect = s.selectedYear == s.correctYear;
      if (isCorrect) {
        views.setTextViewText(R.id.quiz_status, s.streak > 1 ? ("Correct! " + s.streak + " in a row") : "Correct!");
        views.setTextColor(R.id.quiz_status, COLOR_CORRECT);
      } else {
        views.setTextViewText(R.id.quiz_status, "It was " + s.correctYear);
        views.setTextColor(R.id.quiz_status, COLOR_WRONG);
      }
    } else {
      String hint = s.bestStreak > 0 ? ("Best: " + s.bestStreak + " · Pick a year") : "Pick the year taken";
      views.setTextViewText(R.id.quiz_status, hint);
      views.setTextColor(R.id.quiz_status, COLOR_MUTED);
    }

    for (int i = 0; i < 4; i++) {
      int viewId = OPTION_VIEW_IDS[i];
      int year = s.options[i];
      if (!hasQuestion || year <= 0) {
        views.setTextViewText(viewId, "—");
        views.setTextColor(viewId, COLOR_TEXT_DIM);
        views.setInt(viewId, "setBackgroundResource", R.drawable.widget_quiz_option_dim);
        views.setOnClickPendingIntent(viewId, nextPending);
        continue;
      }

      views.setTextViewText(viewId, String.valueOf(year));
      if (answered) {
        if (year == s.correctYear) {
          views.setInt(viewId, "setBackgroundResource", R.drawable.widget_quiz_option_correct);
          views.setTextColor(viewId, COLOR_CORRECT);
        } else if (year == s.selectedYear) {
          views.setInt(viewId, "setBackgroundResource", R.drawable.widget_quiz_option_wrong);
          views.setTextColor(viewId, COLOR_WRONG);
        } else {
          views.setInt(viewId, "setBackgroundResource", R.drawable.widget_quiz_option_dim);
          views.setTextColor(viewId, COLOR_TEXT_DIM);
        }
        // Tapping any option after answering conveniently advances to the next photo
        views.setOnClickPendingIntent(viewId, nextPending);
      } else {
        views.setInt(viewId, "setBackgroundResource", R.drawable.widget_quiz_option_bg);
        views.setTextColor(viewId, COLOR_TEXT);
        Intent answerIntent = new Intent(context, QuizWidgetProvider.class);
        answerIntent.setAction(ACTION_QUIZ_ANSWER);
        answerIntent.putExtra(EXTRA_ANSWER_YEAR, year);
        answerIntent.putExtra(EXTRA_QUESTION_PATH, s.lastPath);
        PendingIntent answerPending = PendingIntent.getBroadcast(context, REQ_OPTION_BASE + i, answerIntent, flags);
        views.setOnClickPendingIntent(viewId, answerPending);
      }
    }

    return views;
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'SyncNowWidgetProvider.java',
    `package ${packageName};

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.text.format.DateUtils;
import android.widget.RemoteViews;

public class SyncNowWidgetProvider extends AppWidgetProvider {
  private static final int REQ_OPEN_HOME = 3001;
  private static final int REQ_SYNC_NOW = 3002;

  @Override
  public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
    updateWidgets(context.getApplicationContext(), appWidgetManager, appWidgetIds);
  }

  public static void updateWidgets(Context context, AppWidgetManager manager, int[] appWidgetIds) {
    if (appWidgetIds == null || appWidgetIds.length == 0) return;
    RemoteViews views = buildRemoteViews(context);
    for (int id : appWidgetIds) {
      manager.updateAppWidget(id, views);
    }
  }

  public static void updateAll(Context context) {
    try {
      AppWidgetManager manager = AppWidgetManager.getInstance(context);
      int[] ids = manager.getAppWidgetIds(new ComponentName(context, SyncNowWidgetProvider.class));
      if (ids != null && ids.length > 0) {
        updateWidgets(context, manager, ids);
      }
    } catch (Exception ignored) {}
  }

  private static RemoteViews buildRemoteViews(Context context) {
    SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
    boolean syncing = prefs.getBoolean(BackupWidgetModule.KEY_SYNCING, false);
    int failedCount = prefs.getInt(BackupWidgetModule.KEY_FAILED_COUNT, 0);
    int pendingCount = prefs.getInt(BackupWidgetModule.KEY_PENDING_COUNT, 0);
    long lastSyncMs = prefs.getLong(BackupWidgetModule.KEY_LAST_SYNC_MS, 0L);

    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_sync_now);

    if (syncing) {
      views.setImageViewResource(R.id.sync_widget_dot, R.drawable.widget_dot_syncing);
      views.setTextViewText(R.id.sync_widget_status, "Syncing\\u2026");
      views.setTextViewText(R.id.sync_widget_btn_label, "Open Sync");
    } else if (failedCount > 0) {
      views.setImageViewResource(R.id.sync_widget_dot, R.drawable.widget_dot_error);
      views.setTextViewText(R.id.sync_widget_status, failedCount + " failed");
      views.setTextViewText(R.id.sync_widget_btn_label, "Retry / Sync");
    } else if (pendingCount > 0) {
      views.setImageViewResource(R.id.sync_widget_dot, R.drawable.widget_dot_pending);
      views.setTextViewText(R.id.sync_widget_status, pendingCount + " pending");
      views.setTextViewText(R.id.sync_widget_btn_label, "Sync Now");
    } else {
      views.setImageViewResource(R.id.sync_widget_dot, R.drawable.widget_dot_idle);
      views.setTextViewText(R.id.sync_widget_status, "Up to date");
      views.setTextViewText(R.id.sync_widget_btn_label, "Sync Now");
    }

    if (lastSyncMs > 0L) {
      CharSequence rel = DateUtils.getRelativeTimeSpanString(
        lastSyncMs,
        System.currentTimeMillis(),
        DateUtils.MINUTE_IN_MILLIS,
        DateUtils.FORMAT_ABBREV_RELATIVE
      );
      views.setTextViewText(R.id.sync_widget_last_sync, "Last sync: " + rel);
    } else {
      views.setTextViewText(R.id.sync_widget_last_sync, "Last sync: Never");
    }

    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      flags |= PendingIntent.FLAG_IMMUTABLE;
    }

    // Launch MainActivity cleanly via deep link so Android 12+ foreground-service
    // restrictions are respected when starting a manual sync.
    Intent syncIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(syncing ? "phonebackup:///" : "phonebackup://sync-now"));
    syncIntent.setPackage(context.getPackageName());
    syncIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent syncPending = PendingIntent.getActivity(context, REQ_SYNC_NOW, syncIntent, flags);
    views.setOnClickPendingIntent(R.id.sync_widget_btn, syncPending);

    Intent openIntent = new Intent(
      Intent.ACTION_VIEW,
      Uri.parse(failedCount > 0 ? "phonebackup://pending?tab=failed" : "phonebackup:///")
    );
    openIntent.setPackage(context.getPackageName());
    openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent openPending = PendingIntent.getActivity(context, REQ_OPEN_HOME, openIntent, flags);
    views.setOnClickPendingIntent(R.id.sync_widget_root, openPending);

    return views;
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'StreakStatusWidgetProvider.java',
    `package ${packageName};

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.widget.RemoteViews;

import java.util.Locale;

public class StreakStatusWidgetProvider extends AppWidgetProvider {
  private static final int REQ_OPEN_DASHBOARD = 4001;
  private static final int REQ_OPEN_QUEUE = 4002;

  @Override
  public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
    updateWidgets(context.getApplicationContext(), appWidgetManager, appWidgetIds);
  }

  public static void updateWidgets(Context context, AppWidgetManager manager, int[] appWidgetIds) {
    if (appWidgetIds == null || appWidgetIds.length == 0) return;
    RemoteViews views = buildRemoteViews(context);
    for (int id : appWidgetIds) {
      manager.updateAppWidget(id, views);
    }
  }

  public static void updateAll(Context context) {
    try {
      AppWidgetManager manager = AppWidgetManager.getInstance(context);
      int[] ids = manager.getAppWidgetIds(new ComponentName(context, StreakStatusWidgetProvider.class));
      if (ids != null && ids.length > 0) {
        updateWidgets(context, manager, ids);
      }
    } catch (Exception ignored) {}
  }

  private static String formatBytesCompact(long bytes) {
    if (bytes <= 0L) return "Backed up";
    double kb = bytes / 1024.0;
    if (kb < 1024.0) return String.format(Locale.US, "%.0f KB", kb);
    double mb = kb / 1024.0;
    if (mb < 1024.0) return String.format(Locale.US, "%.1f MB", mb);
    double gb = mb / 1024.0;
    if (gb < 1024.0) return String.format(Locale.US, "%.1f GB", gb);
    return String.format(Locale.US, "%.2f TB", gb / 1024.0);
  }

  private static String formatCountCompact(int count) {
    if (count < 1000) return String.valueOf(Math.max(0, count));
    if (count < 10000) return String.format(Locale.US, "%.1fk", count / 1000.0);
    if (count < 1000000) return (count / 1000) + "k";
    return String.format(Locale.US, "%.1fM", count / 1000000.0);
  }

  private static RemoteViews buildRemoteViews(Context context) {
    SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
    int streakCurrent = prefs.getInt(BackupWidgetModule.KEY_STREAK_CURRENT, 0);
    boolean streakAtRisk = prefs.getBoolean(BackupWidgetModule.KEY_STREAK_AT_RISK, false);
    int totalSynced = prefs.getInt(BackupWidgetModule.KEY_TOTAL_SYNCED, 0);
    long totalBytes = prefs.getLong(BackupWidgetModule.KEY_TOTAL_BYTES, 0L);
    int pendingCount = prefs.getInt(BackupWidgetModule.KEY_PENDING_COUNT, 0);
    int failedCount = prefs.getInt(BackupWidgetModule.KEY_FAILED_COUNT, 0);
    String serverLabel = prefs.getString(BackupWidgetModule.KEY_SERVER_LABEL, "");
    if (serverLabel == null) serverLabel = "";

    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_streak_status);

    views.setTextViewText(R.id.streak_widget_badge, streakCurrent + (streakCurrent == 1 ? " day" : " days"));
    views.setTextColor(R.id.streak_widget_badge, Color.parseColor(streakAtRisk ? "#F97316" : "#FBBF24"));
    views.setTextViewText(R.id.streak_widget_backed_up, formatCountCompact(totalSynced));
    views.setTextViewText(R.id.streak_widget_bytes, formatBytesCompact(totalBytes));

    if (failedCount > 0) {
      views.setTextViewText(R.id.streak_widget_queue_count, formatCountCompact(failedCount));
      views.setTextColor(R.id.streak_widget_queue_count, Color.parseColor("#EF4444"));
      views.setTextViewText(R.id.streak_widget_queue_label, "Failed");
      views.setTextViewText(R.id.streak_widget_footer, "Tap Failed to inspect & retry");
    } else if (pendingCount > 0) {
      views.setTextViewText(R.id.streak_widget_queue_count, formatCountCompact(pendingCount));
      views.setTextColor(R.id.streak_widget_queue_count, Color.parseColor("#F59E0B"));
      views.setTextViewText(R.id.streak_widget_queue_label, "Pending");
      views.setTextViewText(
        R.id.streak_widget_footer,
        streakAtRisk ? "Sync today to keep your streak!" : (serverLabel.isEmpty() ? "New files waiting to back up" : serverLabel)
      );
    } else {
      views.setTextViewText(R.id.streak_widget_queue_count, "0");
      views.setTextColor(R.id.streak_widget_queue_count, Color.parseColor("#34D399"));
      views.setTextViewText(R.id.streak_widget_queue_label, "Pending");
      views.setTextViewText(
        R.id.streak_widget_footer,
        streakAtRisk ? "Sync today to keep your streak!" : (serverLabel.isEmpty() ? "All files protected" : serverLabel)
      );
    }

    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      flags |= PendingIntent.FLAG_IMMUTABLE;
    }

    Intent dashIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("phonebackup:///"));
    dashIntent.setPackage(context.getPackageName());
    dashIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent dashPending = PendingIntent.getActivity(context, REQ_OPEN_DASHBOARD, dashIntent, flags);
    views.setOnClickPendingIntent(R.id.streak_widget_root, dashPending);

    String queueUri = failedCount > 0
      ? "phonebackup://pending?tab=failed"
      : (pendingCount > 0 ? "phonebackup://pending" : "phonebackup:///");
    Intent queueIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(queueUri));
    queueIntent.setPackage(context.getPackageName());
    queueIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent queuePending = PendingIntent.getActivity(context, REQ_OPEN_QUEUE, queueIntent, flags);
    views.setOnClickPendingIntent(R.id.streak_widget_queue_card, queuePending);

    return views;
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'OnThisDayWidgetProvider.java',
    `package ${packageName};

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class OnThisDayWidgetProvider extends AppWidgetProvider {
  public static final String ACTION_REFRESH = "${packageName}.ACTION_OTD_REFRESH";
  public static final String ACTION_NEXT = "${packageName}.ACTION_OTD_NEXT";

  private static final String KEY_INDEX = "otd_widget_index";
  private static final String KEY_TOTAL = "otd_widget_total";
  private static final String KEY_YEAR_LABEL = "otd_widget_year_label";
  private static final String KEY_TITLE = "otd_widget_title";
  private static final String KEY_SUBTITLE = "otd_widget_subtitle";
  private static final String KEY_DEEPLINK = "otd_widget_deeplink";
  private static final String KEY_DAY = "otd_widget_day";
  private static final String CACHE_FILE = "otd_widget_thumb.jpg";

  private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
  private static final int REQ_OPEN = 5001;
  private static final int REQ_NEXT = 5002;
  private static final int REQ_REFRESH = 5003;

  @Override
  public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
    final PendingResult pendingResult = goAsync();
    updateInternal(context.getApplicationContext(), appWidgetManager, appWidgetIds, false, false, pendingResult);
  }

  @Override
  public void onReceive(Context context, Intent intent) {
    super.onReceive(context, intent);
    if (intent == null || intent.getAction() == null) return;
    String action = intent.getAction();
    if (!ACTION_REFRESH.equals(action) && !ACTION_NEXT.equals(action)) return;

    Context appContext = context.getApplicationContext();
    AppWidgetManager manager = AppWidgetManager.getInstance(appContext);
    int[] ids = manager.getAppWidgetIds(new ComponentName(appContext, OnThisDayWidgetProvider.class));
    if (ids == null || ids.length == 0) return;

    boolean cycleNext = ACTION_NEXT.equals(action);

    // Show subtle loading state on the cached card immediately without blanking the image.
    applyCached(appContext, manager, ids, cycleNext ? "Loading next\\u2026" : "Refreshing\\u2026");

    final PendingResult pendingResult = goAsync();
    updateInternal(appContext, manager, ids, true, cycleNext, pendingResult);
  }

  public static void updateWidgets(Context context, AppWidgetManager manager, int[] ids, boolean forceRefresh, boolean cycleNext) {
    updateInternal(context.getApplicationContext(), manager, ids, forceRefresh, cycleNext, null);
  }

  static void resetForServerChange(Context context) {
    try {
      SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
      prefs.edit()
        .remove(KEY_INDEX)
        .remove(KEY_TOTAL)
        .remove(KEY_YEAR_LABEL)
        .remove(KEY_TITLE)
        .remove(KEY_SUBTITLE)
        .remove(KEY_DEEPLINK)
        .remove(KEY_DAY)
        .apply();
      File cache = new File(context.getCacheDir(), CACHE_FILE);
      if (cache.exists()) {
        //noinspection ResultOfMethodCallIgnored
        cache.delete();
      }
    } catch (Exception ignored) {}
  }

  private static String todayKey() {
    Calendar cal = Calendar.getInstance();
    return String.format(
      Locale.US,
      "%04d-%02d-%02d",
      cal.get(Calendar.YEAR),
      cal.get(Calendar.MONTH) + 1,
      cal.get(Calendar.DAY_OF_MONTH)
    );
  }

  private static void updateInternal(
    final Context context,
    final AppWidgetManager manager,
    final int[] ids,
    final boolean forceRefresh,
    final boolean cycleNext,
    final PendingResult pendingResult
  ) {
    if (ids == null || ids.length == 0) {
      if (pendingResult != null) {
        try { pendingResult.finish(); } catch (Exception ignored) {}
      }
      return;
    }

    EXECUTOR.execute(() -> {
      try {
        SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
        String ip = prefs.getString(BackupWidgetModule.KEY_SERVER_IP, "");
        int port = prefs.getInt(BackupWidgetModule.KEY_SERVER_PORT, 8000);
        String token = prefs.getString(BackupWidgetModule.KEY_TOKEN, "");
        String deviceId = prefs.getString(BackupWidgetModule.KEY_DEVICE_ID, "");

        if (ip == null || ip.isEmpty() || deviceId == null || deviceId.isEmpty()) {
          applyAll(manager, ids, buildViews(context, null, "On This Day", "No server connected", "Open app to pair", "phonebackup://memories", 0));
          return;
        }

        String today = todayKey();
        String prevDay = prefs.getString(KEY_DAY, "");

        // Preserve the currently displayed memory across passive onUpdate / app-open refreshes.
        if (!forceRefresh && !cycleNext && today.equals(prevDay)) {
          Bitmap cachedBmp = loadBitmap(context);
          int cachedTotal = prefs.getInt(KEY_TOTAL, 0);
          if (cachedBmp != null && cachedTotal > 0) {
            String yearLabel = prefs.getString(KEY_YEAR_LABEL, "On This Day");
            String title = prefs.getString(KEY_TITLE, "Memories");
            String subtitle = prefs.getString(KEY_SUBTITLE, "Tap to open Memories");
            String deepLink = prefs.getString(KEY_DEEPLINK, "phonebackup://memories");
            applyAll(manager, ids, buildViews(context, cachedBmp, yearLabel, title, subtitle, deepLink, cachedTotal));
            return;
          }
        }

        String baseUrl = BackupWidgetProvider.buildBaseUrl(ip, port);
        String encDevice = BackupWidgetProvider.encodeQueryParam(deviceId);
        String encToken = BackupWidgetProvider.encodeQueryParam(token);

        Calendar cal = Calendar.getInstance();
        int tzOffsetMinutes = cal.get(Calendar.ZONE_OFFSET) + cal.get(Calendar.DST_OFFSET);
        int jsTzOffsetMinutes = -(tzOffsetMinutes / 60000);
        String url = baseUrl + "/memories/today?device_id=" + encDevice
          + "&token=" + encToken
          + "&local_date=" + BackupWidgetProvider.encodeQueryParam(today)
          + "&tz_offset_minutes=" + jsTzOffsetMinutes;

        String json = BackupWidgetProvider.httpGetString(url);
        if (json == null) {
          applyCached(context, manager, ids, "Offline \\u00b7 tap refresh");
          return;
        }

        JSONObject root = new JSONObject(json);
        JSONArray groups = root.optJSONArray("groups");
        List<JSONObject> items = new ArrayList<>();
        List<Integer> yearsAgoList = new ArrayList<>();
        if (groups != null) {
          for (int i = 0; i < groups.length(); i++) {
            JSONObject g = groups.getJSONObject(i);
            int yearsAgo = g.optInt("years_ago", 0);
            JSONArray arr = g.optJSONArray("items");
            if (arr == null) continue;
            for (int j = 0; j < arr.length(); j++) {
              items.add(arr.getJSONObject(j));
              yearsAgoList.add(yearsAgo);
            }
          }
        }

        if (items.isEmpty()) {
          prefs.edit()
            .putInt(KEY_INDEX, 0)
            .putInt(KEY_TOTAL, 0)
            .putString(KEY_YEAR_LABEL, "On This Day")
            .putString(KEY_TITLE, "No memories today")
            .putString(KEY_SUBTITLE, "Check back tomorrow")
            .putString(KEY_DEEPLINK, "phonebackup://memories")
            .putString(KEY_DAY, today)
            .apply();
          applyAll(manager, ids, buildViews(context, null, "On This Day", "No memories today", "Check back tomorrow", "phonebackup://memories", 0));
          return;
        }

        int baseIdx = today.equals(prevDay) ? prefs.getInt(KEY_INDEX, 0) : 0;
        if (cycleNext && today.equals(prevDay)) {
          baseIdx += 1;
        }
        int size = items.size();
        int maxTries = Math.min(size, 3);

        int chosenIdx = -1;
        Bitmap chosenBmp = null;
        JSONObject chosenItem = null;
        int chosenYearsAgo = 0;

        for (int attempt = 0; attempt < maxTries; attempt++) {
          int candidateIdx = (((baseIdx + attempt) % size) + size) % size;
          JSONObject candidate = items.get(candidateIdx);
          String relPath = candidate.optString("relative_path", "");
          if (relPath.isEmpty()) continue;

          boolean isVideo = candidate.optBoolean("is_video", false);
          String sourceType = candidate.optString("source_type", "phone");
          String sourceId = candidate.optString("source_id", "");
          String encPath = BackupWidgetProvider.encodeQueryParam(relPath);

          String thumbUrl;
          String downloadUrl;
          if ("shared".equals(sourceType)) {
            String encSource = BackupWidgetProvider.encodeQueryParam(sourceId);
            thumbUrl = baseUrl + "/shared/" + encSource + "/thumbnail?relative_path=" + encPath
              + "&device_id=" + encDevice + "&token=" + encToken;
            downloadUrl = baseUrl + "/shared/" + encSource + "/download?relative_path=" + encPath
              + "&device_id=" + encDevice + "&token=" + encToken;
          } else {
            thumbUrl = baseUrl + "/files/thumbnail?relative_path=" + encPath
              + "&device_id=" + encDevice + "&token=" + encToken;
            downloadUrl = baseUrl + "/files/download?relative_path=" + encPath
              + "&device_id=" + encDevice + "&token=" + encToken;
          }

          Bitmap bmp = BackupWidgetProvider.httpGetBitmap(thumbUrl);
          if (bmp == null && !isVideo) {
            bmp = BackupWidgetProvider.httpGetBitmap(downloadUrl);
          }
          if (bmp != null) {
            chosenIdx = candidateIdx;
            chosenBmp = bmp;
            chosenItem = candidate;
            chosenYearsAgo = yearsAgoList.get(candidateIdx);
            break;
          }
        }

        if (chosenBmp == null || chosenItem == null) {
          applyCached(context, manager, ids, "Could not load photo");
          return;
        }

        saveBitmap(context, chosenBmp);

        String yearPill = chosenYearsAgo <= 0
          ? "Today"
          : (chosenYearsAgo + (chosenYearsAgo == 1 ? " year ago" : " years ago"));
        long captureTime = chosenItem.optLong("capture_time", 0L);
        String title = formatCaptureDate(captureTime);
        if (title.isEmpty()) title = yearPill;
        String subtitle = size > 1
          ? ((chosenIdx + 1) + " of " + size + " \\u00b7 Tap to open")
          : "Tap to open Memories";

        int year = chosenItem.optInt("year", 0);
        if (year <= 0 && captureTime > 0L) {
          long ms = captureTime > 100000000000L ? captureTime : captureTime * 1000L;
          Calendar c = Calendar.getInstance();
          c.setTimeInMillis(ms);
          year = c.get(Calendar.YEAR);
        }
        String deepLink = BackupWidgetProvider.buildItemDeepLink(
          "today",
          "phonebackup://memories",
          chosenItem.optString("relative_path", ""),
          chosenItem.optString("source_type", "phone"),
          chosenItem.optString("source_id", ""),
          chosenItem.optString("source_label", ""),
          chosenItem.optLong("size", 0L),
          captureTime,
          chosenItem.optBoolean("is_video", false),
          year,
          chosenYearsAgo
        );

        prefs.edit()
          .putInt(KEY_INDEX, chosenIdx)
          .putInt(KEY_TOTAL, size)
          .putString(KEY_YEAR_LABEL, yearPill)
          .putString(KEY_TITLE, title)
          .putString(KEY_SUBTITLE, subtitle)
          .putString(KEY_DEEPLINK, deepLink)
          .putString(KEY_DAY, today)
          .apply();

        applyAll(manager, ids, buildViews(context, chosenBmp, yearPill, title, subtitle, deepLink, size));
      } catch (Exception ignored) {
        applyCached(context, manager, ids, "Tap refresh to retry");
      } finally {
        if (pendingResult != null) {
          try { pendingResult.finish(); } catch (Exception ignored) {}
        }
      }
    });
  }

  private static void applyCached(Context context, AppWidgetManager manager, int[] ids, String fallbackSub) {
    SharedPreferences prefs = context.getSharedPreferences(BackupWidgetModule.PREFS_NAME, Context.MODE_PRIVATE);
    Bitmap bmp = loadBitmap(context);
    String yearLabel = prefs.getString(KEY_YEAR_LABEL, "On This Day");
    String title = prefs.getString(KEY_TITLE, "No memories today");
    String deepLink = prefs.getString(KEY_DEEPLINK, "phonebackup://memories");
    int total = prefs.getInt(KEY_TOTAL, 0);
    applyAll(manager, ids, buildViews(context, bmp, yearLabel, title, fallbackSub, deepLink, total));
  }

  private static void applyAll(AppWidgetManager manager, int[] ids, RemoteViews views) {
    for (int id : ids) {
      manager.updateAppWidget(id, views);
    }
  }

  private static RemoteViews buildViews(
    Context context,
    Bitmap bmp,
    String yearPill,
    String title,
    String subtitle,
    String deepLink,
    int total
  ) {
    RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_on_this_day);
    if (bmp != null) {
      views.setImageViewBitmap(R.id.otd_thumbnail, bmp);
    } else {
      views.setImageViewResource(R.id.otd_thumbnail, R.mipmap.ic_launcher);
    }
    views.setTextViewText(R.id.otd_year_pill, yearPill);
    views.setTextViewText(R.id.otd_title, title);
    views.setTextViewText(R.id.otd_subtitle, subtitle);
    views.setViewVisibility(R.id.otd_next_btn, total > 1 ? View.VISIBLE : View.GONE);

    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      flags |= PendingIntent.FLAG_IMMUTABLE;
    }

    String safeLink = (deepLink == null || deepLink.isEmpty()) ? "phonebackup://memories" : deepLink;
    Intent openIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(safeLink));
    openIntent.setPackage(context.getPackageName());
    openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent openPending = PendingIntent.getActivity(context, REQ_OPEN, openIntent, flags);
    views.setOnClickPendingIntent(R.id.otd_thumbnail, openPending);
    views.setOnClickPendingIntent(R.id.otd_label_wrap, openPending);

    Intent nextIntent = new Intent(context, OnThisDayWidgetProvider.class);
    nextIntent.setAction(ACTION_NEXT);
    PendingIntent nextPending = PendingIntent.getBroadcast(context, REQ_NEXT, nextIntent, flags);
    views.setOnClickPendingIntent(R.id.otd_next_btn, nextPending);

    Intent refreshIntent = new Intent(context, OnThisDayWidgetProvider.class);
    refreshIntent.setAction(ACTION_REFRESH);
    PendingIntent refreshPending = PendingIntent.getBroadcast(context, REQ_REFRESH, refreshIntent, flags);
    views.setOnClickPendingIntent(R.id.otd_refresh_btn, refreshPending);

    return views;
  }

  private static String formatCaptureDate(long ts) {
    if (ts <= 0L) return "";
    long ms = ts > 100000000000L ? ts : ts * 1000L;
    return new SimpleDateFormat("MMM d, yyyy", Locale.US).format(new Date(ms));
  }

  private static void saveBitmap(Context context, Bitmap bmp) {
    FileOutputStream out = null;
    try {
      File file = new File(context.getCacheDir(), CACHE_FILE);
      out = new FileOutputStream(file);
      bmp.compress(Bitmap.CompressFormat.JPEG, 82, out);
      out.flush();
    } catch (Exception ignored) {
    } finally {
      if (out != null) {
        try { out.close(); } catch (Exception ignored) {}
      }
    }
  }

  private static Bitmap loadBitmap(Context context) {
    try {
      File file = new File(context.getCacheDir(), CACHE_FILE);
      if (!file.exists()) return null;
      BitmapFactory.Options opts = new BitmapFactory.Options();
      opts.inPreferredConfig = Bitmap.Config.RGB_565;
      return BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
    } catch (Exception ignored) {
      return null;
    }
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'BackupRewindNotifier.java',
    `package ${packageName};

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

final class BackupRewindNotifier {
  private static final String CHANNEL_ID = "random_rewind";
  private static final int NOTIFICATION_ID = 8420;
  private static final String PREFS_NAME = BackupWidgetModule.PREFS_NAME;
  private static final String KEY_LAST_NOTIFIED_DATE = "last_notified_date";

  private BackupRewindNotifier() {}

  static void maybeNotify(Context context, Bitmap bitmap, String label) {
    if (bitmap == null) return;
    if (!isNewDay(context)) return;

    try {
      ensureChannel(context);

      Intent launchIntent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
      PendingIntent contentIntent = null;
      if (launchIntent != null) {
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        contentIntent = PendingIntent.getActivity(context, 0, launchIntent, flags);
      }

      NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.drawable.notification_icon)
        .setContentTitle("Random Rewind")
        .setContentText(label)
        .setLargeIcon(bitmap)
        .setStyle(new NotificationCompat.BigPictureStyle()
          .bigPicture(bitmap)
          .bigLargeIcon((Bitmap) null))
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .setAutoCancel(true)
        .setOnlyAlertOnce(true);

      if (contentIntent != null) {
        builder.setContentIntent(contentIntent);
      }

      NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, builder.build());
      markNotifiedToday(context);
    } catch (SecurityException ignored) {
    } catch (Exception ignored) {
    }
  }

  static void clearForNewDay(Context context) {
    if (!isNewDay(context)) return;
    try {
      NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID);
    } catch (Exception ignored) {
    }
    markNotifiedToday(context);
  }

  private static boolean isNewDay(Context context) {
    SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    String lastNotified = prefs.getString(KEY_LAST_NOTIFIED_DATE, null);
    return !todayStr().equals(lastNotified);
  }

  private static void markNotifiedToday(Context context) {
    SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    prefs.edit().putString(KEY_LAST_NOTIFIED_DATE, todayStr()).apply();
  }

  private static String todayStr() {
    return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
  }

  private static void ensureChannel(Context context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
    NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
    if (manager == null) return;
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return;

    NotificationChannel channel = new NotificationChannel(
      CHANNEL_ID,
      "Random Rewind",
      NotificationManager.IMPORTANCE_DEFAULT
    );
    channel.setDescription("Daily memory thumbnail on your lock screen");
    channel.setSound(null, null);
    channel.enableVibration(false);
    manager.createNotificationChannel(channel);
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'BackupP2PServerModule.java',
    `package ${packageName};

import android.content.Context;
import android.net.wifi.WifiManager;
import android.util.Base64;
import android.util.Log;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class BackupP2PServerModule extends ReactContextBaseJavaModule {
  private static final String MODULE_NAME = "PhoneBackupP2PServer";
  private static final String TAG = "P2PServer";

  private static ServerSocket serverSocket;
  private static DatagramSocket udpBeaconSocket;
  private static final int UDP_BEACON_PORT = 8822;
  private static ExecutorService executorService;
  private static final AtomicBoolean isRunning = new AtomicBoolean(false);
  private static int activePort = 8088;

  private static String deviceId = "";
  private static String deviceName = "";
  private static String username = "";
  private static WifiManager.MulticastLock multicastLock;

  public BackupP2PServerModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @NonNull
  @Override
  public String getName() {
    return MODULE_NAME;
  }

  private void emitEvent(String eventName, WritableMap params) {
    try {
      getReactApplicationContext()
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
        .emit(eventName, params);
    } catch (Exception e) {
      Log.w(TAG, "Failed to emit event: " + eventName, e);
    }
  }

  @ReactMethod
  public void startServer(int port, String configJson, Promise promise) {
    synchronized (BackupP2PServerModule.class) {
      try {
        if (configJson != null && !configJson.isEmpty()) {
          JSONObject cfg = new JSONObject(configJson);
          deviceId = cfg.optString("deviceId", deviceId);
          deviceName = cfg.optString("deviceName", deviceName);
          username = cfg.optString("username", username);
        }

        if (isRunning.get() && serverSocket != null && !serverSocket.isClosed()) {
          WritableMap res = Arguments.createMap();
          res.putBoolean("running", true);
          res.putInt("port", activePort);
          res.putString("deviceId", deviceId);
          promise.resolve(res);
          return;
        }

        activePort = (port >= 1024 && port <= 65535) ? port : 8088;

        try {
          serverSocket = new ServerSocket();
          serverSocket.setReuseAddress(true);
          serverSocket.bind(new java.net.InetSocketAddress(activePort));
        } catch (Exception bindEx) {
          serverSocket = new ServerSocket();
          serverSocket.setReuseAddress(true);
          serverSocket.bind(new java.net.InetSocketAddress(0));
          activePort = serverSocket.getLocalPort();
        }

        isRunning.set(true);
        executorService = Executors.newCachedThreadPool();

        executorService.execute(new Runnable() {
          @Override
          public void run() {
            while (isRunning.get()) {
              try {
                Socket clientSocket = serverSocket.accept();
                executorService.execute(new ClientHandler(clientSocket));
              } catch (SocketException se) {
                break;
              } catch (Exception e) {
                if (isRunning.get()) {
                  Log.e(TAG, "Accept error", e);
                }
              }
            }
          }
        });

        acquireMulticastLockInternal();
        startUdpBeaconListenerInternal();

        WritableMap res = Arguments.createMap();
        res.putBoolean("running", true);
        res.putInt("port", activePort);
        res.putString("deviceId", deviceId);
        promise.resolve(res);
      } catch (Exception e) {
        promise.reject("E_P2P_START_FAILED", e.getMessage(), e);
      }
    }
  }

  @ReactMethod
  public void stopServer(Promise promise) {
    synchronized (BackupP2PServerModule.class) {
      try {
        isRunning.set(false);
        if (serverSocket != null && !serverSocket.isClosed()) {
          serverSocket.close();
        }
        serverSocket = null;

        if (udpBeaconSocket != null && !udpBeaconSocket.isClosed()) {
          udpBeaconSocket.close();
        }
        udpBeaconSocket = null;

        if (executorService != null) {
          executorService.shutdownNow();
          executorService = null;
        }

        releaseMulticastLockInternal();
        promise.resolve(true);
      } catch (Exception e) {
        promise.reject("E_P2P_STOP_FAILED", e.getMessage(), e);
      }
    }
  }

  @ReactMethod
  public void getServerStatus(Promise promise) {
    WritableMap res = Arguments.createMap();
    res.putBoolean("running", isRunning.get());
    res.putInt("port", activePort);
    res.putString("deviceId", deviceId);
    res.putString("deviceName", deviceName);
    res.putString("username", username);
    promise.resolve(res);
  }

  @ReactMethod
  public void updateIdentity(String configJson, Promise promise) {
    try {
      if (configJson != null && !configJson.isEmpty()) {
        JSONObject cfg = new JSONObject(configJson);
        deviceId = cfg.optString("deviceId", deviceId);
        deviceName = cfg.optString("deviceName", deviceName);
        username = cfg.optString("username", username);
      }
      promise.resolve(true);
    } catch (Exception e) {
      promise.reject("E_P2P_IDENTITY_FAILED", e.getMessage(), e);
    }
  }

  @ReactMethod
  public void getVideoThumbnail(String videoUri, Promise promise) {
    try {
      MediaMetadataRetriever retriever = new MediaMetadataRetriever();
      if (videoUri.startsWith("content://")) {
        retriever.setDataSource(getReactApplicationContext(), Uri.parse(videoUri));
      } else {
        String cleanPath = videoUri.startsWith("file://") ? videoUri.substring(7) : videoUri;
        retriever.setDataSource(cleanPath);
      }
      Bitmap bmp = retriever.getFrameAtTime(1000000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
      if (bmp == null) bmp = retriever.getFrameAtTime();
      retriever.release();
      if (bmp != null) {
        File thumbDir = new File(getReactApplicationContext().getFilesDir(), "p2p_thumbs");
        if (!thumbDir.exists()) thumbDir.mkdirs();
        File thumbFile = new File(thumbDir, "thumb_" + System.currentTimeMillis() + ".jpg");
        FileOutputStream thumbFos = new FileOutputStream(thumbFile);
        bmp.compress(Bitmap.CompressFormat.JPEG, 85, thumbFos);
        thumbFos.flush();
        thumbFos.close();
        promise.resolve("file://" + thumbFile.getAbsolutePath());
      } else {
        promise.resolve(null);
      }
    } catch (Exception e) {
      promise.resolve(null);
    }
  }

  @ReactMethod
  public void updateFeedManifest(String feedManifestJson, Promise promise) {
    try {
      File p2pDir = new File(getReactApplicationContext().getFilesDir(), "p2p_shared");
      if (!p2pDir.exists()) p2pDir.mkdirs();
      File manifestFile = new File(p2pDir, "feed_manifest.json");
      FileOutputStream fos = new FileOutputStream(manifestFile);
      fos.write(feedManifestJson.getBytes(StandardCharsets.UTF_8));
      fos.flush();
      fos.close();
      promise.resolve(true);
    } catch (Exception e) {
      promise.reject("E_P2P_MANIFEST_FAILED", e.getMessage(), e);
    }
  }

  @ReactMethod
  public void broadcastUdpBeacon(Promise promise) {
    Executors.newSingleThreadExecutor().execute(new Runnable() {
      @Override
      public void run() {
        try {
          DatagramSocket socket = new DatagramSocket();
          socket.setBroadcast(true);
          JSONObject probe = new JSONObject();
          probe.put("type", "p2p_probe");
          probe.put("service", "phone-backup-p2p");
          probe.put("device_id", deviceId);
          byte[] data = probe.toString().getBytes(StandardCharsets.UTF_8);
          DatagramPacket packet = new DatagramPacket(data, data.length, InetAddress.getByName("255.255.255.255"), UDP_BEACON_PORT);
          socket.send(packet);
          socket.close();
          promise.resolve(true);
        } catch (Exception e) {
          promise.resolve(false);
        }
      }
    });
  }

  private void startUdpBeaconListenerInternal() {
    try {
      if (udpBeaconSocket != null && !udpBeaconSocket.isClosed()) {
        try { udpBeaconSocket.close(); } catch (Exception ignored) {}
      }
      udpBeaconSocket = new DatagramSocket(null);
      udpBeaconSocket.setReuseAddress(true);
      udpBeaconSocket.setBroadcast(true);
      udpBeaconSocket.bind(new java.net.InetSocketAddress(UDP_BEACON_PORT));
      executorService.execute(new Runnable() {
        @Override
        public void run() {
          byte[] buf = new byte[1024];
          while (isRunning.get() && udpBeaconSocket != null && !udpBeaconSocket.isClosed()) {
            try {
              DatagramPacket packet = new DatagramPacket(buf, buf.length);
              udpBeaconSocket.receive(packet);
              String msg = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
              if (msg.contains("p2p_probe") || msg.contains("phone-backup-p2p")) {
                JSONObject reply = new JSONObject();
                reply.put("service", "phone-backup-p2p");
                reply.put("status", "ok");
                reply.put("device_id", deviceId);
                reply.put("device_name", deviceName);
                reply.put("username", username);
                reply.put("p2p_port", activePort);
                reply.put("protocol_version", 1);
                byte[] replyBytes = reply.toString().getBytes(StandardCharsets.UTF_8);
                DatagramPacket replyPacket = new DatagramPacket(replyBytes, replyBytes.length, packet.getAddress(), packet.getPort());
                udpBeaconSocket.send(replyPacket);
              }
            } catch (SocketException se) {
              break;
            } catch (Exception e) {
              if (isRunning.get()) Log.w(TAG, "UDP beacon error", e);
            }
          }
        }
      });
    } catch (Exception e) {
      Log.w(TAG, "Could not bind UDP beacon port " + UDP_BEACON_PORT, e);
    }
  }

  private void acquireMulticastLockInternal() {
    try {
      Context context = getReactApplicationContext().getApplicationContext();
      WifiManager wifi = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
      if (wifi != null && (multicastLock == null || !multicastLock.isHeld())) {
        multicastLock = wifi.createMulticastLock("PhoneBackupP2PMulticast");
        multicastLock.setReferenceCounted(true);
        multicastLock.acquire();
      }
    } catch (Exception ignored) {}
  }

  private void releaseMulticastLockInternal() {
    try {
      if (multicastLock != null && multicastLock.isHeld()) {
        multicastLock.release();
        multicastLock = null;
      }
    } catch (Exception ignored) {}
  }

  private class ClientHandler implements Runnable {
    private final Socket socket;

    ClientHandler(Socket socket) {
      this.socket = socket;
    }

    @Override
    public void run() {
      try {
        socket.setSoTimeout(15000);
        InputStream in = socket.getInputStream();
        OutputStream out = new BufferedOutputStream(socket.getOutputStream());

        String requestLine = readLine(in);
        if (requestLine == null || requestLine.isEmpty()) {
          socket.close();
          return;
        }

        String[] parts = requestLine.split(" ");
        if (parts.length < 2) {
          socket.close();
          return;
        }

        String method = parts[0].toUpperCase();
        String path = parts[1];

        int contentLength = 0;
        String contentType = "";
        String rangeHeader = "";
        String headerLine;
        while ((headerLine = readLine(in)) != null && !headerLine.isEmpty()) {
          int colonIdx = headerLine.indexOf(":");
          if (colonIdx > 0) {
            String name = headerLine.substring(0, colonIdx).trim().toLowerCase();
            String value = headerLine.substring(colonIdx + 1).trim();
            if ("content-length".equals(name)) {
              try { contentLength = Integer.parseInt(value); } catch (Exception ignored) {}
            } else if ("content-type".equals(name)) {
              contentType = value;
            } else if ("range".equals(name)) {
              rangeHeader = value;
            }
          }
        }

        if ("OPTIONS".equals(method)) {
          writeCorsResponse(out, 200, "OK");
          out.flush();
          socket.close();
          return;
        }

        if ("GET".equals(method) && path.startsWith("/p2p/ping")) {
          JSONObject resp = new JSONObject();
          resp.put("status", "ok");
          resp.put("service", "phone-backup-p2p");
          resp.put("device_id", deviceId);
          resp.put("device_name", deviceName);
          resp.put("username", username);
          resp.put("p2p_port", activePort);
          resp.put("protocol_version", 1);
          writeJsonResponse(out, 200, resp.toString());
        } else if ("GET".equals(method) && path.startsWith("/p2p/status")) {
          JSONObject st = new JSONObject();
          st.put("status", "ok");
          st.put("device_id", deviceId);
          st.put("device_name", deviceName);
          st.put("username", username);
          st.put("running", isRunning.get());
          st.put("port", activePort);
          File cacheDir = getReactApplicationContext().getCacheDir();
          st.put("free_space", cacheDir.getFreeSpace());
          st.put("total_space", cacheDir.getTotalSpace());
          writeJsonResponse(out, 200, st.toString());
        } else if ("POST".equals(method) && path.startsWith("/p2p/pair")) {
          byte[] bodyBytes = readExactBytes(in, contentLength);
          String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);
          JSONObject req = new JSONObject(bodyStr);

          String action = req.optString("action", "request");
          String peerDeviceId = req.optString("device_id", "");
          String peerDeviceName = req.optString("device_name", "Nearby Peer");
          String peerUsername = req.optString("username", "");
          String pin = req.optString("pin", "");
          int peerPort = req.optInt("port", 8088);
          String remoteIp = socket.getInetAddress() != null ? socket.getInetAddress().getHostAddress() : "";

          WritableMap eventParams = Arguments.createMap();
          eventParams.putString("action", action);
          eventParams.putString("deviceId", peerDeviceId);
          eventParams.putString("deviceName", peerDeviceName);
          eventParams.putString("username", peerUsername);
          eventParams.putString("pin", pin);
          eventParams.putString("ip", remoteIp);
          eventParams.putInt("port", peerPort);
          if ("accepted".equals(action) || "confirm".equals(action)) {
            emitEvent("p2p_pair_accepted", eventParams);
            JSONObject resp = new JSONObject();
            resp.put("status", "accepted");
            resp.put("peer_device_id", deviceId);
            resp.put("peer_device_name", deviceName);
            resp.put("peer_username", username);
            resp.put("pin", pin);
            writeJsonResponse(out, 200, resp.toString());
          } else {
            emitEvent("p2p_pair_request", eventParams);
            JSONObject resp = new JSONObject();
            resp.put("status", "pending");
            resp.put("peer_device_id", deviceId);
            resp.put("peer_device_name", deviceName);
            resp.put("peer_username", username);
            resp.put("pin", pin);
            writeJsonResponse(out, 200, resp.toString());
          }
        } else if ("POST".equals(method) && path.startsWith("/p2p/upload")) {
          String query = "";
          int qIdx = path.indexOf("?");
          if (qIdx >= 0) {
            query = path.substring(qIdx + 1);
          }
          String shareId = "p2p_" + System.currentTimeMillis();
          String originalName = "media_" + System.currentTimeMillis();
          for (String pair : query.split("&")) {
            int eq = pair.indexOf("=");
            if (eq > 0) {
              String k = pair.substring(0, eq).trim();
              String v = pair.substring(eq + 1).trim();
              try { v = java.net.URLDecoder.decode(v, "UTF-8"); } catch (Exception ignored) {}
              if ("share_id".equals(k)) shareId = v;
              else if ("name".equals(k)) originalName = v;
            }
          }

          File p2pDir = new File(getReactApplicationContext().getFilesDir(), "p2p_shared");
          if (!p2pDir.exists()) p2pDir.mkdirs();

          String safeName = shareId + "_" + System.currentTimeMillis() + "_" + new File(originalName).getName();
          File targetFile = new File(p2pDir, safeName);
          FileOutputStream fos = new FileOutputStream(targetFile);

          if (contentLength > 0) {
            byte[] buf = new byte[65536];
            long bytesRemaining = contentLength;
            while (bytesRemaining > 0) {
              int toRead = (int) Math.min(buf.length, bytesRemaining);
              int read = in.read(buf, 0, toRead);
              if (read == -1) break;
              fos.write(buf, 0, read);
              bytesRemaining -= read;
            }
          } else {
            byte[] buf = new byte[65536];
            int read;
            while ((read = in.read(buf)) != -1) {
              fos.write(buf, 0, read);
            }
          }
          fos.flush();
          fos.close();

          String thumbUri = "";
          String ext = safeName.toLowerCase();
          if (ext.endsWith(".mp4") || ext.endsWith(".mov") || ext.endsWith(".mkv") || ext.endsWith(".webm") || ext.endsWith(".3gp") || ext.endsWith(".m4v")) {
            try {
              MediaMetadataRetriever retriever = new MediaMetadataRetriever();
              retriever.setDataSource(targetFile.getAbsolutePath());
              Bitmap bmp = retriever.getFrameAtTime(1000000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
              if (bmp == null) bmp = retriever.getFrameAtTime();
              retriever.release();
              if (bmp != null) {
                File thumbFile = new File(p2pDir, safeName + "_thumb.jpg");
                FileOutputStream thumbFos = new FileOutputStream(thumbFile);
                bmp.compress(Bitmap.CompressFormat.JPEG, 85, thumbFos);
                thumbFos.flush();
                thumbFos.close();
                thumbUri = "file://" + thumbFile.getAbsolutePath();
              }
            } catch (Exception ignored) {}
          } else if (ext.endsWith(".jpg") || ext.endsWith(".jpeg") || ext.endsWith(".png") || ext.endsWith(".webp")) {
            thumbUri = "file://" + targetFile.getAbsolutePath();
          }

          JSONObject resp = new JSONObject();
          resp.put("ok", true);
          resp.put("fileName", safeName);
          resp.put("uri", "file://" + targetFile.getAbsolutePath());
          if (!thumbUri.isEmpty()) {
            resp.put("thumbUri", thumbUri);
          }
          resp.put("size", targetFile.length());
          writeJsonResponse(out, 200, resp.toString());
        } else if ("POST".equals(method) && path.startsWith("/p2p/share")) {
          byte[] bodyBytes = readExactBytes(in, contentLength);
          String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);
          JSONObject req = new JSONObject(bodyStr);

          String shareId = req.optString("share_id", "p2p_" + System.currentTimeMillis());
          String sharedByDeviceId = req.optString("shared_by_device_id", "");
          String sharedByDeviceName = req.optString("shared_by_device_name", "Peer");
          String sharedByUsername = req.optString("shared_by_username", "");
          String caption = req.optString("caption", "");
          String postKind = req.optString("post_kind", "direct_post");
          long createdAt = req.optLong("created_at", System.currentTimeMillis());

          File p2pDir = new File(getReactApplicationContext().getFilesDir(), "p2p_shared");
          if (!p2pDir.exists()) p2pDir.mkdirs();

          JSONArray filesArr = req.optJSONArray("files");
          JSONArray savedFilesArr = new JSONArray();

          if (filesArr != null) {
            for (int i = 0; i < filesArr.length(); i++) {
              JSONObject fObj = filesArr.getJSONObject(i);
              String originalName = fObj.optString("name", "file_" + i);
              String safeName = shareId + "_" + System.currentTimeMillis() + "_" + new File(originalName).getName();
              String b64 = fObj.optString("base64", "");

              String preUploadedName = fObj.optString("fileName", "");
              if (!preUploadedName.isEmpty()) {
                File targetFile = new File(p2pDir, preUploadedName);
                if (!targetFile.exists()) {
                  targetFile = new File(getReactApplicationContext().getCacheDir(), "p2p_shared/" + preUploadedName);
                }
                if (targetFile.exists()) {
                  JSONObject savedObj = new JSONObject();
                  savedObj.put("name", originalName);
                  savedObj.put("fileName", preUploadedName);
                  savedObj.put("uri", "file://" + targetFile.getAbsolutePath());
                  String thumbUri = fObj.optString("thumbUri", "");
                  if (thumbUri.isEmpty()) {
                    File thumbFile = new File(targetFile.getParentFile(), targetFile.getName() + "_thumb.jpg");
                    if (thumbFile.exists()) {
                      thumbUri = "file://" + thumbFile.getAbsolutePath();
                    }
                  }
                  if (!thumbUri.isEmpty()) {
                    savedObj.put("thumbUri", thumbUri);
                    savedObj.put("thumb_uri", thumbUri);
                  }
                  savedObj.put("size", targetFile.length());
                  savedFilesArr.put(savedObj);
                  continue;
                }
              }

              if (!b64.isEmpty()) {
                byte[] decoded = Base64.decode(b64, Base64.DEFAULT);
                File targetFile = new File(p2pDir, safeName);
                FileOutputStream fos = new FileOutputStream(targetFile);
                fos.write(decoded);
                fos.flush();
                fos.close();

                JSONObject savedObj = new JSONObject();
                savedObj.put("name", originalName);
                savedObj.put("fileName", safeName);
                savedObj.put("uri", "file://" + targetFile.getAbsolutePath());
                savedObj.put("size", targetFile.length());
                savedFilesArr.put(savedObj);
              }
            }
          }

          WritableMap eventParams = Arguments.createMap();
          eventParams.putString("shareId", shareId);
          eventParams.putString("sharedByDeviceId", sharedByDeviceId);
          eventParams.putString("sharedByDeviceName", sharedByDeviceName);
          eventParams.putString("sharedByUsername", sharedByUsername);
          eventParams.putString("caption", caption);
          eventParams.putString("postKind", postKind);
          eventParams.putDouble("createdAt", (double) createdAt);
          eventParams.putString("filesJson", savedFilesArr.toString());
          emitEvent("p2p_incoming_share", eventParams);

          JSONObject resp = new JSONObject();
          try {
            File manifestFile = new File(p2pDir, "feed_manifest.json");
            JSONArray manifestItems = new JSONArray();
            if (manifestFile.exists() && manifestFile.isFile()) {
              FileInputStream fis = new FileInputStream(manifestFile);
              byte[] mData = new byte[(int) manifestFile.length()];
              fis.read(mData);
              fis.close();
              JSONObject mObj = new JSONObject(new String(mData, StandardCharsets.UTF_8));
              manifestItems = mObj.optJSONArray("items");
              if (manifestItems == null) manifestItems = new JSONArray();
            }
            JSONObject newPost = new JSONObject();
            newPost.put("id", shareId);
            newPost.put("shared_by_device_id", sharedByDeviceId);
            newPost.put("shared_by_device_name", sharedByDeviceName);
            newPost.put("shared_by_username", sharedByUsername);
            newPost.put("caption", caption);
            newPost.put("post_kind", postKind);
            newPost.put("created_at", createdAt);
            newPost.put("files", savedFilesArr);

            JSONArray updatedItems = new JSONArray();
            updatedItems.put(newPost);
            for (int j = 0; j < Math.min(manifestItems.length(), 199); j++) {
              updatedItems.put(manifestItems.get(j));
            }
            JSONObject fullManifest = new JSONObject();
            fullManifest.put("items", updatedItems);
            fullManifest.put("status", "ok");

            FileOutputStream mFos = new FileOutputStream(manifestFile);
            mFos.write(fullManifest.toString().getBytes(StandardCharsets.UTF_8));
            mFos.flush();
            mFos.close();
          } catch (Exception eManifest) {
            Log.w(TAG, "Failed updating manifest", eManifest);
          }

          resp.put("ok", true);
          resp.put("share_id", shareId);
          writeJsonResponse(out, 200, resp.toString());
        } else if ("GET".equals(method) && path.startsWith("/p2p/files/")) {
          String rawFilename = path.substring("/p2p/files/".length());
          String safeFilename = new File(rawFilename).getName();
          File p2pDir = new File(getReactApplicationContext().getFilesDir(), "p2p_shared");
          File targetFile = new File(p2pDir, safeFilename);
          if (!targetFile.exists()) {
            targetFile = new File(getReactApplicationContext().getCacheDir(), "p2p_shared/" + safeFilename);
          }

          if (targetFile.exists() && targetFile.isFile()) {
            writeFileResponse(out, targetFile, rangeHeader);
          } else {
            writeNotFound(out);
          }
        } else if ("GET".equals(method) && path.startsWith("/p2p/feed")) {
          File p2pDir = new File(getReactApplicationContext().getFilesDir(), "p2p_shared");
          File manifestFile = new File(p2pDir, "feed_manifest.json");
          if (!manifestFile.exists()) {
            manifestFile = new File(getReactApplicationContext().getCacheDir(), "p2p_shared/feed_manifest.json");
          }
          if (manifestFile.exists() && manifestFile.isFile()) {
            try {
              FileInputStream fis = new FileInputStream(manifestFile);
              byte[] data = new byte[(int) manifestFile.length()];
              fis.read(data);
              fis.close();
              String jsonStr = new String(data, StandardCharsets.UTF_8);
              writeJsonResponse(out, 200, jsonStr);
            } catch (Exception e) {
              writeJsonResponse(out, 200, "{\\"items\\":[],\\"status\\":\\"ok\\"}");
            }
          } else {
            writeJsonResponse(out, 200, "{\\"items\\":[],\\"status\\":\\"ok\\"}");
          }
        } else if ("POST".equals(method) && path.startsWith("/p2p/react")) {
          byte[] bodyBytes = readExactBytes(in, contentLength);
          String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);
          JSONObject req = new JSONObject(bodyStr);

          String shareId = req.optString("share_id", "");
          String emoji = req.optString("emoji", "");
          String reactAction = req.optString("action", "add");
          String reactorDeviceId = req.optString("reactor_device_id", "");
          String reactorName = req.optString("reactor_name", "Nearby Peer");

          WritableMap eventParams = Arguments.createMap();
          eventParams.putString("shareId", shareId);
          eventParams.putString("emoji", emoji);
          eventParams.putString("action", reactAction);
          eventParams.putString("reactorDeviceId", reactorDeviceId);
          eventParams.putString("reactorName", reactorName);
          emitEvent("p2p_incoming_reaction", eventParams);

          JSONObject resp = new JSONObject();
          resp.put("ok", true);
          resp.put("status", "success");
          writeJsonResponse(out, 200, resp.toString());
        } else if ("POST".equals(method) && path.startsWith("/p2p/comment")) {
          byte[] bodyBytes = readExactBytes(in, contentLength);
          String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);
          JSONObject req = new JSONObject(bodyStr);

          String shareId = req.optString("share_id", "");
          String commentId = req.optString("comment_id", "");
          String commentAction = req.optString("action", "add");
          JSONObject commentObj = req.optJSONObject("comment");

          WritableMap eventParams = Arguments.createMap();
          eventParams.putString("shareId", shareId);
          eventParams.putString("commentId", commentId);
          eventParams.putString("action", commentAction);
          if (commentObj != null) {
            eventParams.putString("commentJson", commentObj.toString());
          }
          emitEvent("p2p_incoming_comment", eventParams);

          JSONObject resp = new JSONObject();
          resp.put("ok", true);
          resp.put("status", "success");
          writeJsonResponse(out, 200, resp.toString());
        } else {
          writeNotFound(out);
        }

        out.flush();
      } catch (Exception e) {
        Log.w(TAG, "Request handle error", e);
      } finally {
        try { socket.close(); } catch (Exception ignored) {}
      }
    }

    private String readLine(InputStream in) throws IOException {
      StringBuilder sb = new StringBuilder();
      int c;
      while ((c = in.read()) != -1) {
        if (c == '\\r') {
          int next = in.read();
          if (next == '\\n' || next == -1) break;
          sb.append((char) c).append((char) next);
        } else if (c == '\\n') {
          break;
        } else {
          sb.append((char) c);
        }
      }
      return sb.toString();
    }

    private byte[] readExactBytes(InputStream in, int length) throws IOException {
      byte[] data = new byte[length];
      int totalRead = 0;
      while (totalRead < length) {
        int read = in.read(data, totalRead, length - totalRead);
        if (read == -1) break;
        totalRead += read;
      }
      return data;
    }

    private void writeJsonResponse(OutputStream out, int status, String json) throws IOException {
      byte[] jsonBytes = json.getBytes(StandardCharsets.UTF_8);
      String header = "HTTP/1.1 " + status + " OK\\r\\n" +
        "Content-Type: application/json; charset=utf-8\\r\\n" +
        "Content-Length: " + jsonBytes.length + "\\r\\n" +
        "Access-Control-Allow-Origin: *\\r\\n" +
        "Connection: close\\r\\n\\r\\n";
      out.write(header.getBytes(StandardCharsets.UTF_8));
      out.write(jsonBytes);
    }

    private void writeCorsResponse(OutputStream out, int status, String msg) throws IOException {
      String header = "HTTP/1.1 " + status + " " + msg + "\\r\\n" +
        "Access-Control-Allow-Origin: *\\r\\n" +
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\\r\\n" +
        "Access-Control-Allow-Headers: Content-Type, Authorization, X-Device-Id\\r\\n" +
        "Content-Length: 0\\r\\n" +
        "Connection: close\\r\\n\\r\\n";
      out.write(header.getBytes(StandardCharsets.UTF_8));
    }

    private void writeFileResponse(OutputStream out, File file) throws IOException {
      writeFileResponse(out, file, "");
    }

    private void writeFileResponse(OutputStream out, File file, String rangeHeader) throws IOException {
      String contentType = "application/octet-stream";
      String lower = file.getName().toLowerCase();
      if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) contentType = "image/jpeg";
      else if (lower.endsWith(".png")) contentType = "image/png";
      else if (lower.endsWith(".webp")) contentType = "image/webp";
      else if (lower.endsWith(".mp4")) contentType = "video/mp4";

      long fileLength = file.length();
      long start = 0;
      long end = fileLength - 1;
      boolean isRange = false;

      if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
        String rangeSpec = rangeHeader.substring("bytes=".length()).trim();
        int dashIdx = rangeSpec.indexOf("-");
        if (dashIdx >= 0) {
          try {
            String startStr = rangeSpec.substring(0, dashIdx).trim();
            String endStr = rangeSpec.substring(dashIdx + 1).trim();
            if (!startStr.isEmpty()) {
              start = Long.parseLong(startStr);
            }
            if (!endStr.isEmpty()) {
              end = Long.parseLong(endStr);
            }
            if (end >= fileLength) {
              end = fileLength - 1;
            }
            if (start <= end && start < fileLength) {
              isRange = true;
            }
          } catch (Exception ignored) {}
        }
      }

      if (isRange) {
        long contentLength = end - start + 1;
        String header = "HTTP/1.1 206 Partial Content\\r\\n" +
          "Content-Type: " + contentType + "\\r\\n" +
          "Content-Length: " + contentLength + "\\r\\n" +
          "Content-Range: bytes " + start + "-" + end + "/" + fileLength + "\\r\\n" +
          "Accept-Ranges: bytes\\r\\n" +
          "Access-Control-Allow-Origin: *\\r\\n" +
          "Connection: close\\r\\n\\r\\n";
        out.write(header.getBytes(StandardCharsets.UTF_8));

        FileInputStream fis = new FileInputStream(file);
        try {
          long toSkip = start;
          while (toSkip > 0) {
            long skipped = fis.skip(toSkip);
            if (skipped <= 0) break;
            toSkip -= skipped;
          }
          byte[] buf = new byte[8192];
          long remaining = contentLength;
          while (remaining > 0) {
            int toRead = (int) Math.min((long) buf.length, remaining);
            int n = fis.read(buf, 0, toRead);
            if (n == -1) break;
            out.write(buf, 0, n);
            remaining -= n;
          }
        } finally {
          fis.close();
        }
      } else {
        String header = "HTTP/1.1 200 OK\\r\\n" +
          "Content-Type: " + contentType + "\\r\\n" +
          "Content-Length: " + fileLength + "\\r\\n" +
          "Accept-Ranges: bytes\\r\\n" +
          "Access-Control-Allow-Origin: *\\r\\n" +
          "Connection: close\\r\\n\\r\\n";
        out.write(header.getBytes(StandardCharsets.UTF_8));

        FileInputStream fis = new FileInputStream(file);
        try {
          byte[] buf = new byte[8192];
          int n;
          while ((n = fis.read(buf)) != -1) {
            out.write(buf, 0, n);
          }
        } finally {
          fis.close();
        }
      }
    }

    private void writeNotFound(OutputStream out) throws IOException {
      String body = "{\\"error\\":\\"not_found\\"}";
      byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
      String header = "HTTP/1.1 404 Not Found\\r\\n" +
        "Content-Type: application/json\\r\\n" +
        "Content-Length: " + bytes.length + "\\r\\n" +
        "Connection: close\\r\\n\\r\\n";
      out.write(header.getBytes(StandardCharsets.UTF_8));
      out.write(bytes);
    }
  }
}
`
  );

  writeJavaFile(
    javaDir,
    'BackupWakeLockPackage.java',
    `package ${packageName};

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class BackupWakeLockPackage implements ReactPackage {
  @Override
  public List<NativeModule> createNativeModules(ReactApplicationContext reactContext) {
    return Arrays.<NativeModule>asList(
      new BackupWakeLockModule(reactContext),
      new BackupWidgetModule(reactContext),
      new BackupP2PServerModule(reactContext));
  }

  @Override
  public List<ViewManager> createViewManagers(ReactApplicationContext reactContext) {
    return Collections.emptyList();
  }
}
`
  );
}

function writeWidgetResources(projectRoot) {
  const resDir = path.join(projectRoot, 'app', 'src', 'main', 'res');
  const xmlDir = path.join(resDir, 'xml');
  const layoutDir = path.join(resDir, 'layout');
  const drawableDir = path.join(resDir, 'drawable');
  fs.mkdirSync(xmlDir, { recursive: true });
  fs.mkdirSync(layoutDir, { recursive: true });
  fs.mkdirSync(drawableDir, { recursive: true });

  // Shared widget drawables
  fs.writeFileSync(
    path.join(drawableDir, 'widget_bg_rounded.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#121622" />
    <corners android:radius="20dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_pill_bg.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#B30D111C" />
    <stroke android:width="1dp" android:color="#33FFFFFF" />
    <corners android:radius="999dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_btn_circle.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="oval">
    <solid android:color="#B30D111C" />
    <stroke android:width="1dp" android:color="#33FFFFFF" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_scrim_bottom.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <gradient
        android:angle="90"
        android:startColor="#E60B0F1A"
        android:centerColor="#800B0F1A"
        android:endColor="#000B0F1A" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'ic_widget_refresh.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M17.65,6.35C16.2,4.9 14.21,4 12,4c-4.42,0 -7.99,3.58 -7.99,8s3.57,8 7.99,8c3.73,0 6.84,-2.55 7.73,-6h-2.08c-0.82,2.33 -3.04,4 -5.65,4 -3.31,0 -6,-2.69 -6,-6s2.69,-6 6,-6c1.66,0 3.14,0.69 4.22,1.78L13,11h7V4l-2.35,2.35z" />
</vector>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_quiz_photo_bg.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#0E121C" />
    <corners android:radius="14dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_quiz_option_bg.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#222A3D" />
    <stroke android:width="1dp" android:color="#38445E" />
    <corners android:radius="10dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_quiz_option_correct.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#1E5E43" />
    <stroke android:width="1.5dp" android:color="#34D399" />
    <corners android:radius="10dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_quiz_option_wrong.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#5E232A" />
    <stroke android:width="1.5dp" android:color="#F87171" />
    <corners android:radius="10dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_quiz_option_dim.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#181E2D" />
    <stroke android:width="1dp" android:color="#262F42" />
    <corners android:radius="10dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_quiz_next_bg.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#2563EB" />
    <corners android:radius="999dp" />
</shape>
`,
    'utf8'
  );

  // Widget 1: Memories & Roulette (2x2 resizable)
  fs.writeFileSync(
    path.join(xmlDir, 'backup_widget_info.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="140dp"
    android:minHeight="140dp"
    android:targetCellWidth="2"
    android:targetCellHeight="2"
    android:updatePeriodMillis="21600000"
    android:previewImage="@mipmap/ic_launcher"
    android:initialLayout="@layout/widget_backup_rewind"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen">
</appwidget-provider>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(layoutDir, 'widget_backup_rewind.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg_rounded"
    android:clipToOutline="true">

    <ImageView
        android:id="@+id/widget_thumbnail"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="centerCrop"
        android:contentDescription="Memories and Roulette thumbnail" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_gravity="top"
        android:orientation="horizontal"
        android:gravity="center_vertical"
        android:padding="8dp">

        <TextView
            android:id="@+id/widget_mode_pill"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:background="@drawable/widget_pill_bg"
            android:paddingLeft="10dp"
            android:paddingRight="10dp"
            android:paddingTop="4dp"
            android:paddingBottom="4dp"
            android:textColor="#FFFFFF"
            android:textSize="11sp"
            android:textStyle="bold"
            android:text="Today" />

        <FrameLayout
            android:layout_width="0dp"
            android:layout_height="1dp"
            android:layout_weight="1" />

        <ImageView
            android:id="@+id/widget_refresh_btn"
            android:layout_width="34dp"
            android:layout_height="34dp"
            android:background="@drawable/widget_btn_circle"
            android:padding="7dp"
            android:src="@drawable/ic_widget_refresh"
            android:scaleType="centerInside"
            android:contentDescription="Refresh photo" />
    </LinearLayout>

    <LinearLayout
        android:id="@+id/widget_label_wrap"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_gravity="bottom"
        android:orientation="vertical"
        android:background="@drawable/widget_scrim_bottom"
        android:paddingLeft="12dp"
        android:paddingRight="12dp"
        android:paddingTop="24dp"
        android:paddingBottom="10dp">

        <TextView
            android:id="@+id/widget_label"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:textColor="#FFFFFF"
            android:textSize="13sp"
            android:textStyle="bold"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="On this day" />

        <TextView
            android:id="@+id/widget_subtitle"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:textColor="#CBD5E1"
            android:textSize="10sp"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="Tap to open" />
    </LinearLayout>
</FrameLayout>
`,
    'utf8'
  );

  // Widget 2: Guess the Year Quiz (4x2 resizable)
  fs.writeFileSync(
    path.join(xmlDir, 'quiz_widget_info.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="250dp"
    android:minHeight="130dp"
    android:targetCellWidth="4"
    android:targetCellHeight="2"
    android:updatePeriodMillis="21600000"
    android:previewImage="@mipmap/ic_launcher"
    android:initialLayout="@layout/widget_quiz"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen">
</appwidget-provider>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(layoutDir, 'widget_quiz.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="horizontal"
    android:background="@drawable/widget_bg_rounded"
    android:clipToOutline="true"
    android:padding="10dp">

    <FrameLayout
        android:layout_width="0dp"
        android:layout_height="match_parent"
        android:layout_weight="0.44"
        android:background="@drawable/widget_quiz_photo_bg"
        android:clipToOutline="true">

        <ImageView
            android:id="@+id/quiz_photo"
            android:layout_width="match_parent"
            android:layout_height="match_parent"
            android:scaleType="centerCrop"
            android:contentDescription="Guess the year photo" />

        <TextView
            android:id="@+id/quiz_streak_badge"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_gravity="top|start"
            android:layout_margin="6dp"
            android:background="@drawable/widget_pill_bg"
            android:paddingLeft="8dp"
            android:paddingRight="8dp"
            android:paddingTop="3dp"
            android:paddingBottom="3dp"
            android:textColor="#FBBF24"
            android:textSize="10sp"
            android:textStyle="bold"
            android:visibility="gone"
            android:text="Streak 1" />
    </FrameLayout>

    <LinearLayout
        android:layout_width="0dp"
        android:layout_height="match_parent"
        android:layout_weight="0.56"
        android:orientation="vertical"
        android:paddingLeft="10dp">

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="horizontal"
            android:gravity="center_vertical">

            <TextView
                android:id="@+id/quiz_title"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:textColor="#FFFFFF"
                android:textSize="13sp"
                android:textStyle="bold"
                android:maxLines="1"
                android:ellipsize="end"
                android:text="Guess the Year" />

            <TextView
                android:id="@+id/quiz_next_btn"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:background="@drawable/widget_quiz_next_bg"
                android:paddingLeft="10dp"
                android:paddingRight="10dp"
                android:paddingTop="4dp"
                android:paddingBottom="4dp"
                android:textColor="#FFFFFF"
                android:textSize="11sp"
                android:textStyle="bold"
                android:text="Next ↻" />
        </LinearLayout>

        <TextView
            android:id="@+id/quiz_status"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="2dp"
            android:textColor="#94A3B8"
            android:textSize="11sp"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="Pick the year taken" />

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="0dp"
            android:layout_weight="1"
            android:layout_marginTop="6dp"
            android:orientation="vertical">

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="0dp"
                android:layout_weight="1"
                android:orientation="horizontal">

                <TextView
                    android:id="@+id/quiz_opt_0"
                    android:layout_width="0dp"
                    android:layout_height="match_parent"
                    android:layout_weight="1"
                    android:layout_marginRight="3dp"
                    android:gravity="center"
                    android:background="@drawable/widget_quiz_option_bg"
                    android:textColor="#FFFFFF"
                    android:textSize="12sp"
                    android:textStyle="bold"
                    android:maxLines="1"
                    android:text="—" />

                <TextView
                    android:id="@+id/quiz_opt_1"
                    android:layout_width="0dp"
                    android:layout_height="match_parent"
                    android:layout_weight="1"
                    android:layout_marginLeft="3dp"
                    android:gravity="center"
                    android:background="@drawable/widget_quiz_option_bg"
                    android:textColor="#FFFFFF"
                    android:textSize="12sp"
                    android:textStyle="bold"
                    android:maxLines="1"
                    android:text="—" />
            </LinearLayout>

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="0dp"
                android:layout_weight="1"
                android:layout_marginTop="6dp"
                android:orientation="horizontal">

                <TextView
                    android:id="@+id/quiz_opt_2"
                    android:layout_width="0dp"
                    android:layout_height="match_parent"
                    android:layout_weight="1"
                    android:layout_marginRight="3dp"
                    android:gravity="center"
                    android:background="@drawable/widget_quiz_option_bg"
                    android:textColor="#FFFFFF"
                    android:textSize="12sp"
                    android:textStyle="bold"
                    android:maxLines="1"
                    android:text="—" />

                <TextView
                    android:id="@+id/quiz_opt_3"
                    android:layout_width="0dp"
                    android:layout_height="match_parent"
                    android:layout_weight="1"
                    android:layout_marginLeft="3dp"
                    android:gravity="center"
                    android:background="@drawable/widget_quiz_option_bg"
                    android:textColor="#FFFFFF"
                    android:textSize="12sp"
                    android:textStyle="bold"
                    android:maxLines="1"
                    android:text="—" />
            </LinearLayout>
        </LinearLayout>
    </LinearLayout>
</LinearLayout>
`,
    'utf8'
  );
  // Widget 3: Sync Now (2x1 resizable)
  fs.writeFileSync(
    path.join(drawableDir, 'widget_dot_idle.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="oval">
    <solid android:color="#10B981" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_dot_pending.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="oval">
    <solid android:color="#F59E0B" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_dot_syncing.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="oval">
    <solid android:color="#3B82F6" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_dot_error.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="oval">
    <solid android:color="#EF4444" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_cta_bg.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#2563EB" />
    <corners android:radius="14dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'widget_stat_bg.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#1E2433" />
    <stroke android:width="1dp" android:color="#26FFFFFF" />
    <corners android:radius="12dp" />
</shape>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'ic_widget_sync.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M19.35,10.04A7.49,7.49 0,0 0,12 4C9.11,4 6.6,5.64 5.35,8.04A5.994,5.994 0,0 0,0 14c0,3.31 2.69,6 6,6h13c2.76,0 5,-2.24 5,-5 0,-2.64 -2.05,-4.78 -4.65,-4.96zM14,13v4h-4v-4H7l5,-5 5,5h-3z" />
</vector>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(drawableDir, 'ic_widget_next.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="20dp"
    android:height="20dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M10,6L8.59,7.41 13.17,12l-4.58,4.59L10,18l6,-6z" />
</vector>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(xmlDir, 'sync_now_widget_info.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="120dp"
    android:minHeight="72dp"
    android:targetCellWidth="2"
    android:targetCellHeight="1"
    android:updatePeriodMillis="1800000"
    android:previewImage="@mipmap/ic_launcher"
    android:initialLayout="@layout/widget_sync_now"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen">
</appwidget-provider>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(layoutDir, 'widget_sync_now.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/sync_widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical"
    android:gravity="center_vertical"
    android:background="@drawable/widget_bg_rounded"
    android:paddingLeft="10dp"
    android:paddingRight="10dp"
    android:paddingTop="8dp"
    android:paddingBottom="8dp">

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:orientation="horizontal"
        android:gravity="center_vertical">

        <ImageView
            android:id="@+id/sync_widget_dot"
            android:layout_width="8dp"
            android:layout_height="8dp"
            android:src="@drawable/widget_dot_idle"
            android:contentDescription="Sync status indicator" />

        <TextView
            android:id="@+id/sync_widget_status"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:layout_marginStart="6dp"
            android:textColor="#FFFFFF"
            android:textSize="12sp"
            android:textStyle="bold"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="Ready" />
    </LinearLayout>

    <TextView
        android:id="@+id/sync_widget_last_sync"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="1dp"
        android:textColor="#94A3B8"
        android:textSize="10sp"
        android:maxLines="1"
        android:ellipsize="end"
        android:text="Last sync: Never" />

    <LinearLayout
        android:id="@+id/sync_widget_btn"
        android:layout_width="match_parent"
        android:layout_height="30dp"
        android:layout_marginTop="6dp"
        android:orientation="horizontal"
        android:gravity="center"
        android:background="@drawable/widget_cta_bg"
        android:paddingLeft="10dp"
        android:paddingRight="10dp">

        <ImageView
            android:layout_width="14dp"
            android:layout_height="14dp"
            android:src="@drawable/ic_widget_sync"
            android:contentDescription="Sync now icon" />

        <TextView
            android:id="@+id/sync_widget_btn_label"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginStart="5dp"
            android:textColor="#FFFFFF"
            android:textSize="11sp"
            android:textStyle="bold"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="Sync Now" />
    </LinearLayout>
</LinearLayout>
`,
    'utf8'
  );

  // Widget 4: Backup Streak & Status (3x2 resizable)
  fs.writeFileSync(
    path.join(xmlDir, 'streak_status_widget_info.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="180dp"
    android:minHeight="110dp"
    android:targetCellWidth="3"
    android:targetCellHeight="2"
    android:updatePeriodMillis="1800000"
    android:previewImage="@mipmap/ic_launcher"
    android:initialLayout="@layout/widget_streak_status"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen">
</appwidget-provider>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(layoutDir, 'widget_streak_status.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/streak_widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical"
    android:background="@drawable/widget_bg_rounded"
    android:padding="12dp">

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:orientation="horizontal"
        android:gravity="center_vertical">

        <TextView
            android:id="@+id/streak_widget_title"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:textColor="#FFFFFF"
            android:textSize="13sp"
            android:textStyle="bold"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="Backup Streak" />

        <TextView
            android:id="@+id/streak_widget_badge"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:background="@drawable/widget_pill_bg"
            android:paddingLeft="8dp"
            android:paddingRight="8dp"
            android:paddingTop="3dp"
            android:paddingBottom="3dp"
            android:textColor="#FBBF24"
            android:textSize="11sp"
            android:textStyle="bold"
            android:text="0 days" />
    </LinearLayout>

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_weight="1"
        android:layout_marginTop="8dp"
        android:orientation="horizontal">

        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_weight="1"
            android:layout_marginEnd="4dp"
            android:orientation="vertical"
            android:gravity="center"
            android:background="@drawable/widget_stat_bg"
            android:padding="6dp">

            <TextView
                android:id="@+id/streak_widget_backed_up"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:textColor="#FFFFFF"
                android:textSize="15sp"
                android:textStyle="bold"
                android:text="0" />

            <TextView
                android:id="@+id/streak_widget_bytes"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:textColor="#94A3B8"
                android:textSize="9sp"
                android:text="Backed up" />
        </LinearLayout>

        <LinearLayout
            android:id="@+id/streak_widget_queue_card"
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_weight="1"
            android:layout_marginStart="4dp"
            android:orientation="vertical"
            android:gravity="center"
            android:background="@drawable/widget_stat_bg"
            android:padding="6dp">

            <TextView
                android:id="@+id/streak_widget_queue_count"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:textColor="#34D399"
                android:textSize="15sp"
                android:textStyle="bold"
                android:text="0" />

            <TextView
                android:id="@+id/streak_widget_queue_label"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:textColor="#94A3B8"
                android:textSize="9sp"
                android:text="Pending" />
        </LinearLayout>
    </LinearLayout>

    <TextView
        android:id="@+id/streak_widget_footer"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="6dp"
        android:textColor="#94A3B8"
        android:textSize="10sp"
        android:maxLines="1"
        android:ellipsize="end"
        android:text="Tap to open backup dashboard" />
</LinearLayout>
`,
    'utf8'
  );

  // Widget 5: On This Day (2x2 resizable)
  fs.writeFileSync(
    path.join(xmlDir, 'on_this_day_widget_info.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="140dp"
    android:minHeight="140dp"
    android:targetCellWidth="2"
    android:targetCellHeight="2"
    android:updatePeriodMillis="21600000"
    android:previewImage="@mipmap/ic_launcher"
    android:initialLayout="@layout/widget_on_this_day"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen">
</appwidget-provider>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(layoutDir, 'widget_on_this_day.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg_rounded"
    android:clipToOutline="true">

    <ImageView
        android:id="@+id/otd_thumbnail"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:scaleType="centerCrop"
        android:contentDescription="On This Day memory photo" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_gravity="top"
        android:orientation="horizontal"
        android:gravity="center_vertical"
        android:padding="8dp">

        <TextView
            android:id="@+id/otd_year_pill"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:background="@drawable/widget_pill_bg"
            android:paddingLeft="10dp"
            android:paddingRight="10dp"
            android:paddingTop="4dp"
            android:paddingBottom="4dp"
            android:textColor="#FFFFFF"
            android:textSize="10sp"
            android:textStyle="bold"
            android:text="On This Day" />

        <FrameLayout
            android:layout_width="0dp"
            android:layout_height="1dp"
            android:layout_weight="1" />

        <ImageView
            android:id="@+id/otd_next_btn"
            android:layout_width="32dp"
            android:layout_height="32dp"
            android:layout_marginEnd="4dp"
            android:background="@drawable/widget_btn_circle"
            android:padding="6dp"
            android:src="@drawable/ic_widget_next"
            android:scaleType="centerInside"
            android:visibility="gone"
            android:contentDescription="Next memory" />

        <ImageView
            android:id="@+id/otd_refresh_btn"
            android:layout_width="32dp"
            android:layout_height="32dp"
            android:background="@drawable/widget_btn_circle"
            android:padding="6dp"
            android:src="@drawable/ic_widget_refresh"
            android:scaleType="centerInside"
            android:contentDescription="Refresh memories" />
    </LinearLayout>

    <LinearLayout
        android:id="@+id/otd_label_wrap"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_gravity="bottom"
        android:orientation="vertical"
        android:background="@drawable/widget_scrim_bottom"
        android:paddingLeft="12dp"
        android:paddingRight="12dp"
        android:paddingTop="24dp"
        android:paddingBottom="10dp">

        <TextView
            android:id="@+id/otd_title"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:textColor="#FFFFFF"
            android:textSize="13sp"
            android:textStyle="bold"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="No memories today" />

        <TextView
            android:id="@+id/otd_subtitle"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:textColor="#CBD5E1"
            android:textSize="10sp"
            android:maxLines="1"
            android:ellipsize="end"
            android:text="Tap refresh to check" />
    </LinearLayout>
</FrameLayout>
`,
    'utf8'
  );
}

function customizeMainApplication(contents, language) {
  let modified = contents;

  if (language === 'kt') {
    // 1. Add OkHttp imports if not present
    const kotlinImports = [
      'import com.facebook.react.modules.network.OkHttpClientProvider',
      'import com.facebook.react.modules.network.OkHttpClientFactory',
      'import okhttp3.OkHttpClient',
      'import okhttp3.Dispatcher',
      'import okhttp3.ConnectionPool',
      'import java.util.concurrent.TimeUnit',
    ];

    const missingKotlinImports = kotlinImports.filter((imp) => !modified.includes(imp));
    if (missingKotlinImports.length > 0) {
      modified = modified.replace(
        /package\s+[^\n]+/,
        `$&\n\n${missingKotlinImports.join('\n')}`
      );
    }

    // 2. Add BackupWakeLockPackage to package list
    if (!modified.includes('BackupWakeLockPackage()')) {
      if (modified.includes('PackageList(this).packages.apply {')) {
        modified = modified.replace(
          /(PackageList\(this\)\.packages\.apply\s*\{\s*)/,
          '$1\n          add(BackupWakeLockPackage())\n'
        );
      } else if (modified.includes('val packages = PackageList(this).packages')) {
        modified = modified.replace(
          'val packages = PackageList(this).packages',
          'val packages = PackageList(this).packages\n            packages.add(BackupWakeLockPackage())'
        );
      } else if (modified.includes('return PackageList(this).packages')) {
        modified = modified.replace(
          'return PackageList(this).packages',
          'val packages = PackageList(this).packages\n            packages.add(BackupWakeLockPackage())\n            return packages'
        );
      }
    }

    // 3. Add OkHttpClientProvider configuration in onCreate
    if (!modified.includes('OkHttpClientProvider.setOkHttpClientFactory')) {
      const okHttpConfigKotlin = `    // Configure high-performance OkHttp connection pool & dispatcher so UI API calls
    // (Reels, Feed, Library, Thumbnails) execute in parallel without queueing behind active sync uploads.
    OkHttpClientProvider.setOkHttpClientFactory(object : OkHttpClientFactory {
      override fun createNewNetworkModuleClient(): OkHttpClient {
        val dispatcher = Dispatcher().apply {
          // High enough that feed/reels thumbs + API calls never queue behind
          // each other under multi-user Docker / LAN load.
          maxRequests = 256
          maxRequestsPerHost = 128
        }
        val connectionPool = ConnectionPool(64, 5, TimeUnit.MINUTES)
        return OkHttpClientProvider.createClientBuilder()
          .dispatcher(dispatcher)
          .connectionPool(connectionPool)
          .build()
      }
    })\n`;

      if (modified.includes('super.onCreate()')) {
        modified = modified.replace(
          /super\.onCreate\(\)\s*/,
          `$&\n${okHttpConfigKotlin}\n`
        );
      }
    }

    return modified;
  }

  if (language === 'java') {
    // 1. Add OkHttp imports if not present
    const javaImports = [
      'import com.facebook.react.modules.network.OkHttpClientProvider;',
      'import com.facebook.react.modules.network.OkHttpClientFactory;',
      'import okhttp3.OkHttpClient;',
      'import okhttp3.Dispatcher;',
      'import okhttp3.ConnectionPool;',
      'import java.util.concurrent.TimeUnit;',
    ];

    const missingJavaImports = javaImports.filter((imp) => !modified.includes(imp));
    if (missingJavaImports.length > 0) {
      modified = modified.replace(
        /package\s+[^\n]+/,
        `$&\n\n${missingJavaImports.join('\n')}`
      );
    }

    // 2. Add BackupWakeLockPackage to package list
    if (!modified.includes('BackupWakeLockPackage')) {
      if (modified.includes('new PackageList(this).getPackages()')) {
        modified = modified.replace(
          /(List<ReactPackage> packages = new PackageList\(this\)\.getPackages\(\);\s*)/,
          '$1\n          packages.add(new BackupWakeLockPackage());\n'
        );
      }
    }

    // 3. Add OkHttpClientProvider configuration in onCreate
    if (!modified.includes('OkHttpClientProvider.setOkHttpClientFactory')) {
      const okHttpConfigJava = `    // Configure high-performance OkHttp connection pool & dispatcher so UI API calls
    // (Reels, Feed, Library, Thumbnails) execute in parallel without queueing behind active sync uploads.
    OkHttpClientProvider.setOkHttpClientFactory(new OkHttpClientFactory() {
      @Override
      public OkHttpClient createNewNetworkModuleClient() {
        Dispatcher dispatcher = new Dispatcher();
        dispatcher.setMaxRequests(256);
        dispatcher.setMaxRequestsPerHost(128);
        ConnectionPool connectionPool = new ConnectionPool(64, 5, TimeUnit.MINUTES);
        return OkHttpClientProvider.createClientBuilder()
          .dispatcher(dispatcher)
          .connectionPool(connectionPool)
          .build();
      }
    });\n`;

      if (modified.includes('super.onCreate();')) {
        modified = modified.replace(
          /super\.onCreate\(\);\s*/,
          `$&\n${okHttpConfigJava}\n`
        );
      }
    }

    return modified;
  }

  return contents;
}

function withBackupWakeLock(config) {
  const packageName = getAndroidPackageName(config);

  config = withDangerousMod(config, [
    'android',
    (configWithMod) => {
      writeNativeModules(configWithMod.modRequest.platformProjectRoot, packageName);
      writeWidgetResources(configWithMod.modRequest.platformProjectRoot);
      return configWithMod;
    },
  ]);

  return withMainApplication(config, (configWithMainApplication) => {
    configWithMainApplication.modResults.contents = customizeMainApplication(
      configWithMainApplication.modResults.contents,
      configWithMainApplication.modResults.language
    );
    return configWithMainApplication;
  });
}

module.exports = function withBackgroundActionsDataSync(config) {
  config = withBackupWakeLock(config);
  const packageName = getAndroidPackageName(config);

  return withAndroidManifest(config, (configWithManifest) => {
    const androidManifest = configWithManifest.modResults;
    androidManifest.manifest.$ = androidManifest.manifest.$ || {};
    androidManifest.manifest.$['xmlns:android'] =
      androidManifest.manifest.$['xmlns:android'] || ANDROID_NS;

    ensureUsesPermission(androidManifest, 'android.permission.FOREGROUND_SERVICE');
    ensureUsesPermission(androidManifest, DATA_SYNC_PERMISSION);
    ensureUsesPermission(androidManifest, 'android.permission.ACCESS_WIFI_STATE');
    ensureUsesPermission(androidManifest, 'android.permission.CHANGE_WIFI_MULTICAST_STATE');
    ensureBackgroundActionsService(androidManifest);
    ensureWidgetReceiver(androidManifest, packageName);
    ensureQuizWidgetReceiver(androidManifest, packageName);
    ensureSyncNowWidgetReceiver(androidManifest, packageName);
    ensureStreakStatusWidgetReceiver(androidManifest, packageName);
    ensureOnThisDayWidgetReceiver(androidManifest, packageName);

    return configWithManifest;
  });
};