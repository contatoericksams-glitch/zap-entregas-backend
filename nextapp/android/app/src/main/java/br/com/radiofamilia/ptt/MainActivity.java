package br.com.radiofamilia.ptt;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.os.*;
import android.text.InputFilter;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import java.security.SecureRandom;
import okhttp3.HttpUrl;

public class MainActivity extends Activity implements PttService.Listener {
    private static final int INK = 0xff24212a;
    private static final int MUTED = 0xff62636a;
    private static final int WHITE = 0xfffdfdfd;
    private static final int SURFACE = 0xfff4f3f4;
    private static final int ICE = 0xff2584a6;
    private static final int GREEN = 0xff158042;
    private static final int RED = 0xffb22b42;
    private static final int PERMISSIONS = 11;
    private static final String DEFAULT_ADDRESS = "https://nextapp-homologacao.onrender.com/radio";
    private SharedPreferences preferences;
    private PttService radio;
    private boolean bound;
    private int ownId, contactId;
    private String ownName = "", contactName;
    private boolean connected, transmitting, receiving, contactOnline;
    private TextView idText, statusText, contactText, talkText;
    private Button shareButton, searchButton;
    private EditText search;
    private LinearLayout talk;
    private Microphone microphone;

    private final ServiceConnection connection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            radio = ((PttService.LocalBinder) binder).getService();
            radio.addListener(MainActivity.this);
            if (address().isEmpty()) statusText.setText("Configure o servidor na engrenagem");
            else connect();
        }
        @Override public void onServiceDisconnected(ComponentName name) { radio = null; }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        preferences = getSharedPreferences("nextapp", MODE_PRIVATE);
        setVolumeControlStream(android.media.AudioManager.STREAM_MUSIC);
        getWindow().setStatusBarColor(SURFACE);
        getWindow().setNavigationBarColor(SURFACE);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(SURFACE);
        LinearLayout page = column();
        page.setPadding(dp(22), dp(16), dp(22), dp(26));
        scroll.addView(page);
        setContentView(scroll);

        LinearLayout header = row();
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.nextapp_logo);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        logo.setContentDescription("Nextapp");
        header.addView(logo, new LinearLayout.LayoutParams(dp(164), dp(54)));
        header.addView(new View(this), new LinearLayout.LayoutParams(0, 1, 1));
        Button settings = button("⚙");
        settings.setTextSize(24);
        settings.setContentDescription("Configurações");
        settings.setOnClickListener(view -> settings());
        header.addView(settings, new LinearLayout.LayoutParams(dp(48), dp(48)));
        add(page, header, 0);

        LinearLayout idCard = row();
        idCard.setPadding(dp(16), dp(12), dp(12), dp(12));
        idCard.setBackground(shape(WHITE, 22, 0));
        idCard.setElevation(dp(2));
        LinearLayout identity = column();
        identity.addView(text("Seu ID de Rádio", 14, INK, true));
        idText = text("—", 37, INK, true);
        identity.addView(idText);
        idCard.addView(identity, new LinearLayout.LayoutParams(0, -2, 1));
        shareButton = button("Compartilhar");
        shareButton.setOnClickListener(view -> {
            if (ownId == 0) return;
            Intent message = new Intent(Intent.ACTION_SEND).setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, "Meu ID no Nextapp é " + ownId + ".");
            startActivity(Intent.createChooser(message, "Compartilhar meu ID"));
        });
        idCard.addView(shareButton, new LinearLayout.LayoutParams(-2, dp(48)));
        add(page, idCard, 14);

        LinearLayout lookup = row();
        search = new EditText(this);
        search.setSingleLine(true);
        search.setTextColor(INK);
        search.setHintTextColor(MUTED);
        search.setTextSize(15);
        search.setHint("Digite o ID de rádio");
        search.setInputType(InputType.TYPE_CLASS_NUMBER);
        search.setFilters(new InputFilter[]{new InputFilter.LengthFilter(5)});
        search.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH);
        search.setBackground(shape(WHITE, 14, 0xffd6d4d9));
        search.setPadding(dp(12), 0, dp(10), 0);
        search.setOnEditorActionListener((field, action, event) -> {
            if (action != android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH) return false;
            lookup();
            return true;
        });
        lookup.addView(search, new LinearLayout.LayoutParams(0, dp(48), 1));
        searchButton = button("Buscar");
        searchButton.setOnClickListener(view -> lookup());
        LinearLayout.LayoutParams find = new LinearLayout.LayoutParams(-2, dp(48));
        find.leftMargin = dp(8);
        lookup.addView(searchButton, find);
        add(page, lookup, 12);

        contactText = text("", 17, INK, true);
        contactText.setPadding(dp(14), dp(13), dp(14), dp(13));
        contactText.setBackground(shape(WHITE, 18, 0));
        add(page, contactText, 10);

        View spacer = new View(this);
        spacer.setMinimumHeight(dp(24));
        page.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1));
        talk = column();
        talk.setGravity(Gravity.CENTER);
        talk.setElevation(dp(6));
        talk.setContentDescription("Segure para falar");
        microphone = new Microphone();
        talk.addView(microphone, new LinearLayout.LayoutParams(dp(48), dp(48)));
        talkText = text("Segure para falar", 18, INK, true);
        talkText.setGravity(Gravity.CENTER);
        add(talk, talkText, 9);
        int diameter = Math.min(dp(276), getResources().getDisplayMetrics().widthPixels - dp(76));
        LinearLayout.LayoutParams talkSize = new LinearLayout.LayoutParams(diameter, diameter);
        talkSize.gravity = Gravity.CENTER_HORIZONTAL;
        page.addView(talk, talkSize);
        talk.setOnTouchListener((view, event) -> {
            if (radio == null) return false;
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    requestRadioPermissions();
                    return true;
                }
                view.getParent().requestDisallowInterceptTouchEvent(true);
                radio.talkDown();
                return true;
            }
            if (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
                radio.talkUp();
            }
            return true;
        });
        statusText = text("", 17, MUTED, true);
        statusText.setGravity(Gravity.CENTER);
        add(page, statusText, 18);
        ownId = preferences.getInt("id", 0);
        onStatus(address().isEmpty() ? "Configure o servidor na engrenagem" : "Conectando…",
                false, false, false, ownId, "", 0, null, false);
        bound = bindService(new Intent(this, PttService.class), connection, BIND_AUTO_CREATE);
        if (!address().isEmpty()) requestRadioPermissions();
    }

    private String address() { return preferences.getString("url", DEFAULT_ADDRESS); }

    private String credential() {
        String key = preferences.getString("key", "");
        if (!key.isEmpty()) return key;
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder result = new StringBuilder(64);
        for (byte value : bytes) {
            result.append(Character.forDigit((value >>> 4) & 15, 16));
            result.append(Character.forDigit(value & 15, 16));
        }
        key = result.toString();
        return preferences.edit().putString("key", key).commit() ? key : null;
    }

    private void connect() {
        if (radio == null || address().isEmpty()) return;
        String key = credential();
        if (key == null) {
            statusText.setText("Não foi possível salvar o acesso");
            return;
        }
        radio.connect(address(), key, preferences.getString("name", ""), preferences.getInt("id", 0));
        keepReceiving();
    }

    private void keepReceiving() {
        if (radio == null || address().isEmpty() ||
                checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return;
        startForegroundService(new Intent(this, PttService.class));
    }

    private void requestRadioPermissions() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO,
                    Manifest.permission.POST_NOTIFICATIONS}, PERMISSIONS);
            else requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, PERMISSIONS);
        } else keepReceiving();
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == PERMISSIONS) keepReceiving();
    }

    private void lookup() {
        String value = search.getText().toString();
        if (value.length() != 5 || value.charAt(0) == '0') {
            search.setError("Digite um ID de 5 números");
            return;
        }
        int id = Integer.parseInt(value);
        if (id == ownId) {
            search.setError("Esse é o seu ID");
            return;
        }
        if (radio != null) radio.lookup(id);
        ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
                .hideSoftInputFromWindow(search.getWindowToken(), 0);
        search.clearFocus();
    }

    private void settings() {
        LinearLayout fields = column();
        fields.setPadding(dp(24), dp(8), dp(24), dp(4));
        EditText name = new EditText(this);
        name.setSingleLine(true);
        name.setFilters(new InputFilter[]{new InputFilter.LengthFilter(28)});
        name.setHint("Seu nome");
        name.setText(ownName);
        fields.addView(name);
        EditText endpoint = new EditText(this);
        endpoint.setSingleLine(true);
        endpoint.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        endpoint.setHint("Servidor HTTPS");
        endpoint.setText(address());
        fields.addView(endpoint);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Configurações").setView(fields)
                .setNegativeButton("Cancelar", null).setPositiveButton("Salvar", null).create();
        dialog.setOnShowListener(unused -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            HttpUrl parsed = HttpUrl.parse(endpoint.getText().toString().trim());
            if (parsed == null || (!parsed.isHttps() && !parsed.host().equals("localhost") &&
                    !parsed.host().equals("127.0.0.1")) || !parsed.username().isEmpty() ||
                    !parsed.password().isEmpty() || parsed.query() != null || parsed.fragment() != null) {
                endpoint.setError("Informe um endereço HTTPS válido");
                return;
            }
            String url = parsed.newBuilder().encodedPath("/radio").build().toString();
            String label = name.getText().toString().trim();
            boolean changedServer = !url.equals(address());
            SharedPreferences.Editor save = preferences.edit().putString("url", url).putString("name", label);
            if (changedServer) save.remove("id");
            save.apply();
            if (!changedServer && radio != null && connected) radio.rename(label);
            else connect();
            requestRadioPermissions();
            dialog.dismiss();
        }));
        dialog.show();
    }

    @Override public void onStatus(String status, boolean isConnected, boolean isTransmitting, boolean isReceiving,
                                   int id, String name, int target, String targetName, boolean online) {
        if (id != 0 && isConnected && (ownId != id || !ownName.equals(name))) {
            preferences.edit().putInt("id", id).putString("name", name).apply();
        }
        ownId = id;
        ownName = name;
        contactId = target;
        contactName = targetName;
        connected = isConnected;
        transmitting = isTransmitting;
        receiving = isReceiving;
        contactOnline = online;
        idText.setText(id == 0 ? "—" : String.valueOf(id));
        shareButton.setEnabled(id != 0);
        searchButton.setEnabled(connected && !transmitting && !receiving);
        search.setEnabled(searchButton.isEnabled());
        contactText.setVisibility(contactName != null ? View.VISIBLE : View.GONE);
        contactText.setText((contactOnline ? "●  " : "○  ") + contactName + "    ·    ID " + contactId +
                (contactOnline ? " · Online" : " · Offline"));
        contactText.setTextColor(contactOnline ? GREEN : MUTED);
        talk.setEnabled(connected && contactOnline && !receiving);
        talk.setAlpha(connected && contactOnline || transmitting || receiving ? 1f : .65f);
        talk.setBackground(shape(WHITE, 200, transmitting ? RED : receiving ? GREEN : ICE));
        talkText.setText(transmitting ? "Transmitindo" : receiving ? "Recebendo" : "Segure para falar");
        microphone.invalidate();
        statusText.setText(status);
    }

    @Override public void onDestroy() {
        if (radio != null) {
            radio.talkUp();
            radio.removeListener(this);
        }
        if (bound) unbindService(connection);
        super.onDestroy();
    }

    private int dp(int points) { return Math.round(points * getResources().getDisplayMetrics().density); }
    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }
    private LinearLayout row() {
        LinearLayout layout = new LinearLayout(this);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }
    private void add(LinearLayout parent, View child, int gap) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(gap);
        parent.addView(child, params);
    }
    private TextView text(String label, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(label);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }
    private Button button(String label) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextColor(INK);
        button.setAllCaps(false);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setPadding(dp(10), 0, dp(10), 0);
        button.setBackground(shape(WHITE, 16, 0));
        return button;
    }
    private GradientDrawable shape(int fill, int radius, int stroke) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(fill);
        shape.setCornerRadius(dp(radius));
        if (stroke != 0) shape.setStroke(dp(radius == 200 ? 3 : 1), stroke);
        return shape;
    }

    private final class Microphone extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        Microphone() { super(MainActivity.this); }
        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            canvas.save();
            canvas.scale(getWidth() / 48f, getHeight() / 48f);
            paint.setColor(transmitting ? RED : receiving ? GREEN : INK);
            paint.setStyle(Paint.Style.FILL);
            canvas.drawRoundRect(17, 3, 31, 29, 7, 7, paint);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeWidth(3.5f);
            canvas.drawArc(11, 11, 37, 37, 0, 180, false, paint);
            canvas.drawLine(24, 37, 24, 45, paint);
            canvas.drawLine(16, 45, 32, 45, paint);
            canvas.restore();
        }
    }
}
