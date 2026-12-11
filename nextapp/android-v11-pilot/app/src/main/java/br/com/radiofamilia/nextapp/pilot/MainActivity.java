package br.com.radiofamilia.nextapp.pilot;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.util.Arrays;

public final class MainActivity extends Activity {
    private static final String HOST = "nextapp-homologacao.onrender.com";
    private static final String START = "https://" + HOST + "/v11/";
    private static final int MIC_PERMISSION = 11;
    private static final int FILE_PICKER = 12;
    // Existing NEXTAPP PTT handlers own the actual microphone/transport state.
    private static final String PRESS =
        "(()=>{const b=document.getElementById('ptt');if(!b||b.disabled||document.hidden)return false;"
        + "document.dispatchEvent(new KeyboardEvent('keydown',{key:'F8',code:'F8',cancelable:true}));return true})()";
    private static final String RELEASE =
        "document.dispatchEvent(new KeyboardEvent('keyup',{key:'F8',code:'F8',cancelable:true}))";

    private WebView web;
    private PermissionRequest micRequest;
    private ValueCallback<Uri[]> fileResult;
    private boolean micPrompt;
    private boolean volumeHeld;
    private long pressVersion;

    private static boolean originAllowed(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
            && uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private static boolean pageAllowed(Uri uri) {
        return originAllowed(uri) && uri.getPath() != null && uri.getPath().startsWith("/v11/");
    }

    private boolean trustedCurrentPage() {
        String url = web == null ? null : web.getUrl();
        return url != null && pageAllowed(Uri.parse(url));
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        web = new WebView(this);
        web.setBackgroundColor(Color.WHITE);
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            }
            return insets;
        });
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return !pageAllowed(req.getUrl());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest req) {
                boolean micOnly = req.getResources().length == 1
                    && Arrays.asList(req.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
                if (!micOnly || !originAllowed(req.getOrigin()) || !trustedCurrentPage() || micRequest != null) {
                    req.deny();
                    return;
                }
                if (canRecord()) {
                    req.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                } else {
                    micRequest = req;
                    askMic();
                }
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest req) {
                if (micRequest == req) micRequest = null;
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (!trustedCurrentPage()) {
                    result.onReceiveValue(null);
                    return true;
                }
                if (fileResult != null) fileResult.onReceiveValue(null);
                fileResult = result;
                try {
                    Intent intent = params.createIntent();
                    startActivityForResult(intent, FILE_PICKER);
                } catch (ActivityNotFoundException e) {
                    fileResult = null;
                    result.onReceiveValue(null);
                }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(START);
    }

    @Override protected void onActivityResult(int request, int result, Intent intent) {
        super.onActivityResult(request, result, intent);
        if (request == FILE_PICKER && fileResult != null) {
            ValueCallback<Uri[]> resultCallback = fileResult;
            fileResult = null;
            resultCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, intent));
        }
    }

    private boolean canRecord() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    private void askMic() {
        if (!micPrompt) {
            micPrompt = true;
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, MIC_PERMISSION);
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != MIC_PERMISSION) return;
        micPrompt = false;
        PermissionRequest req = micRequest;
        micRequest = null;
        if (req != null) {
            if (canRecord() && trustedCurrentPage() && originAllowed(req.getOrigin())) {
                req.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
            } else {
                req.deny();
            }
        } else if (canRecord()) {
            Toast.makeText(this, "Microfone liberado. Segure Volume + novamente na aba Rádio.", Toast.LENGTH_SHORT).show();
        }
    }

    private void releasePtt() {
        if (!volumeHeld) return;
        volumeHeld = false;
        pressVersion++;
        if (trustedCurrentPage()) web.evaluateJavascript(RELEASE, null);
    }

    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        if (e.getKeyCode() != KeyEvent.KEYCODE_VOLUME_UP) return super.dispatchKeyEvent(e);
        if (e.getAction() == KeyEvent.ACTION_UP && volumeHeld) {
            releasePtt();
            return true;
        }
        if (e.getAction() != KeyEvent.ACTION_DOWN || !hasWindowFocus() || !trustedCurrentPage()) {
            return super.dispatchKeyEvent(e);
        }
        if (e.getRepeatCount() > 0 || volumeHeld) return true;
        volumeHeld = true;
        long press = ++pressVersion;
        if (!canRecord()) {
            web.evaluateJavascript("(()=>{const b=document.getElementById('ptt');return !!b&&!b.disabled&&!document.hidden})()", result -> {
                if (!"true".equals(result)) raiseVolume();
                else if (hasWindowFocus() && trustedCurrentPage() && (pressVersion == press || (pressVersion == press + 1 && !volumeHeld))) askMic();
            });
            return true;
        }
        web.evaluateJavascript(PRESS, result -> { if (!"true".equals(result)) raiseVolume(); });
        return true;
    }

    private void raiseVolume() {
        if (!hasWindowFocus() || isFinishing()) return;
        AudioManager audio = getSystemService(AudioManager.class);
        if (audio != null) audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI);
    }

    @Override public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (!focus) releasePtt();
    }

    @Override protected void onPause() {
        releasePtt();
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override protected void onDestroy() {
        releasePtt();
        if (micRequest != null) { micRequest.deny(); micRequest = null; }
        if (fileResult != null) { fileResult.onReceiveValue(null); fileResult = null; }
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
