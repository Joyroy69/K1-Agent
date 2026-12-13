package com.joyanto.k1agent;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageCapture;
import androidx.camera.core.ImageCaptureException;
import androidx.camera.core.Preview;
import androidx.camera.core.TorchState;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;

import com.google.common.util.concurrent.ListenableFuture;

import java.io.File;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * In-app camera. CameraX is the maintained Android camera stack (Apache-2.0, part of AndroidX), so
 * it works from API 26 without a vendor dependency, keeps the preview inside K1, and lets the
 * captured file stay in the app's private cache until the user sends it.
 *
 * The UI is built in code on purpose: there is no layout inflation, no theme coupling, and the
 * activity never needs the web bundle to be present. AppCompatActivity is used only because
 * CameraX binds to a LifecycleOwner.
 */
public class K1CameraActivity extends AppCompatActivity {

    public static final String EXTRA_FRONT = "front";
    public static final String EXTRA_MULTI = "multi";
    public static final String EXTRA_TAKEN = "taken";
    /** Absolute paths of exactly the files this session created, so no earlier capture is re-attached. */
    public static final String EXTRA_PATHS = "paths";

    private static final int REQ_PERM = 7301;

    private PreviewView preview;
    private ImageView review;
    private ImageButton shutter;
    private ImageButton flip;
    private TextView flash;
    private ImageButton done;
    private ImageButton retake;
    private ImageButton use;
    private TextView count;
    private TextView message;

    private ImageCapture capture;
    private Camera camera;
    private ProcessCameraProvider provider;
    private ExecutorService executor;

    private boolean front;
    private boolean multi;
    private boolean flashOn;
    private boolean capturing;
    private boolean reviewing;
    private File lastFile;
    private int taken;
    private final ArrayList<File> session = new ArrayList<>();

    @Override
    protected void onCreate(@Nullable Bundle state) {
        super.onCreate(state);
        front = getIntent().getBooleanExtra(EXTRA_FRONT, false);
        multi = getIntent().getBooleanExtra(EXTRA_MULTI, false);
        if (state != null) {
            front = state.getBoolean("front", front);
            flashOn = state.getBoolean("flash", false);
            taken = state.getInt("taken", 0);
            String[] kept = state.getStringArray("session");
            if (kept != null) {
                // A rotation recreates the activity; the photos taken so far are still the user's.
                for (String p : kept) {
                    File f = new File(p);
                    if (f.exists()) session.add(f);
                }
            }
            String path = state.getString("last");
            // A rotation or a trip to the background must not lose the picture already captured.
            if (path != null) lastFile = new File(path);
        }
        executor = Executors.newSingleThreadExecutor();
        buildUi();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_PERM);
        } else {
            startCamera();
        }
    }

    // ------------------------------------------------------------------ UI

    private int dp(int v) {
        return Math.round(getResources().getDisplayMetrics().density * v);
    }

    private GradientDrawable pill(int color) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(color);
        return g;
    }

    private ImageButton round(int iconRes, String label, int size) {
        ImageButton b = new ImageButton(this);
        b.setImageResource(iconRes);
        b.setContentDescription(label);
        b.setBackground(pill(0xCC1B1B1F));
        b.setColorFilter(Color.WHITE);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(size), dp(size));
        lp.setMargins(dp(8), 0, dp(8), 0);
        b.setLayoutParams(lp);
        b.setPadding(dp(12), dp(12), dp(12), dp(12));
        return b;
    }

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        preview = new PreviewView(this);
        preview.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        root.addView(preview, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        review = new ImageView(this);
        review.setScaleType(ImageView.ScaleType.FIT_CENTER);
        review.setBackgroundColor(Color.BLACK);
        review.setVisibility(View.GONE);
        root.addView(review, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        message = new TextView(this);
        message.setTextColor(Color.WHITE);
        message.setTextSize(15);
        message.setGravity(Gravity.CENTER);
        message.setPadding(dp(24), dp(24), dp(24), dp(24));
        message.setBackgroundColor(0xE6121214);
        message.setVisibility(View.GONE);
        root.addView(message, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        count = new TextView(this);
        count.setTextColor(Color.WHITE);
        count.setTextSize(13);
        count.setBackground(pill(0xCC1B1B1F));
        count.setPadding(dp(12), dp(6), dp(12), dp(6));
        count.setVisibility(View.GONE);
        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        clp.topMargin = dp(28);
        root.addView(count, clp);

        // Top row: flash and close. The flash control is a labelled pill, not an icon, so it is
        // obvious whether the torch is on before a photo is taken.
        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        flash = new TextView(this);
        flash.setText("Flash off");
        flash.setTextColor(Color.WHITE);
        flash.setTextSize(13);
        flash.setGravity(Gravity.CENTER);
        flash.setBackground(pill(0xCC1B1B1F));
        flash.setPadding(dp(14), dp(9), dp(14), dp(9));
        flash.setContentDescription("Toggle the flash");
        flash.setOnClickListener((v) -> toggleFlash());
        top.addView(flash);
        ImageButton close = round(android.R.drawable.ic_menu_close_clear_cancel, "Close camera", 48);
        close.setOnClickListener((v) -> cancel());
        LinearLayout.LayoutParams grow = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        top.addView(new View(this), grow);
        top.addView(close);
        // Wrap the row so it hugs its content; MATCH_PARENT made it as tall as the screen and the
        // centred close button landed halfway down.
        FrameLayout.LayoutParams tlp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP);
        tlp.setMargins(dp(12), dp(12), dp(12), 0);
        root.addView(top, tlp);

        // Bottom row: retake / shutter / use, plus the front-camera switch.
        LinearLayout bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.HORIZONTAL);
        bottom.setGravity(Gravity.CENTER);

        retake = round(android.R.drawable.ic_menu_revert, "Retake photo", 52);
        retake.setVisibility(View.GONE);
        retake.setOnClickListener((v) -> retakePhoto());
        bottom.addView(retake);

        shutter = round(android.R.drawable.ic_menu_camera, "Take photo", 76);
        shutter.setOnClickListener((v) -> shoot());
        bottom.addView(shutter);

        use = round(android.R.drawable.ic_menu_save, "Use photo", 52);
        use.setVisibility(View.GONE);
        use.setOnClickListener((v) -> acceptPhoto());
        bottom.addView(use);

        FrameLayout.LayoutParams blp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        blp.setMargins(dp(12), 0, dp(12), dp(36));
        root.addView(bottom, blp);

        LinearLayout side = new LinearLayout(this);
        side.setOrientation(LinearLayout.HORIZONTAL);
        side.setGravity(Gravity.CENTER);
        flip = round(android.R.drawable.ic_menu_rotate, "Switch camera", 48);
        flip.setOnClickListener((v) -> switchCamera());
        side.addView(flip);
        done = round(android.R.drawable.ic_menu_upload, "Finish", 48);
        done.setOnClickListener((v) -> finishWithResult());
        done.setVisibility(View.GONE);
        side.addView(done);
        FrameLayout.LayoutParams slp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        slp.bottomMargin = dp(132);
        root.addView(side, slp);

        setContentView(root);
        showCount();
    }

    private void showCount() {
        if (multi && taken > 0) {
            count.setVisibility(View.VISIBLE);
            count.setText(taken + (taken == 1 ? " photo taken" : " photos taken") + " \u00b7 tap Done when finished");
        } else {
            count.setVisibility(View.GONE);
        }
        if (multi && taken > 0) done.setVisibility(View.VISIBLE);
    }

    // ------------------------------------------------------------------ camera

    private void startCamera() {
        ListenableFuture<ProcessCameraProvider> f = ProcessCameraProvider.getInstance(this);
        f.addListener(() -> {
            try {
                provider = f.get();
            } catch (Exception e) {
                fail("The camera is not available on this device.", e);
                return;
            }
            bind();
        }, ContextCompat.getMainExecutor(this));
    }

    private void bind() {
        if (provider == null) return;
        try {
            provider.unbindAll();
            Preview pv = new Preview.Builder().build();
            pv.setSurfaceProvider(preview.getSurfaceProvider());
            capture = new ImageCapture.Builder()
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                    .build();
            CameraSelector sel = front ? CameraSelector.DEFAULT_FRONT_CAMERA : CameraSelector.DEFAULT_BACK_CAMERA;
            camera = provider.bindToLifecycle(this, sel, pv, capture);
            if (flashOn && camera.getCameraInfo().hasFlashUnit()) {
                camera.getCameraControl().enableTorch(true);
            }
            boolean hasFlash = camera.getCameraInfo().hasFlashUnit();
            flash.setAlpha(hasFlash ? 1f : 0.35f);
            flash.setText(flashOn && hasFlash ? "Flash on" : "Flash off");
            message.setVisibility(View.GONE);
        } catch (Exception e) {
            // A device can be missing one of the two cameras even though the other works.
            if (!front) fail("This device has no back camera.", e);
            else {
                front = false;
                bind();
            }
        }
    }

    private void switchCamera() {
        if (reviewing) return;
        front = !front;
        bind();
    }

    private void toggleFlash() {
        if (camera == null || !camera.getCameraInfo().hasFlashUnit()) {
            Toast.makeText(this, "This camera has no flash", Toast.LENGTH_SHORT).show();
            return;
        }
        flashOn = !flashOn;
        camera.getCameraControl().enableTorch(flashOn);
        flash.setText(flashOn ? "Flash on" : "Flash off");
        flash.setAlpha(1f);
    }

    private void shoot() {
        if (capturing || capture == null || reviewing) return;
        capturing = true;
        shutter.setEnabled(false);
        File dir = new File(getCacheDir(), "camera");
        if (!dir.exists()) dir.mkdirs();
        File out = new File(dir, "shot-" + System.currentTimeMillis() + ".jpg");
        ImageCapture.OutputFileOptions opts = new ImageCapture.OutputFileOptions.Builder(out).build();
        capture.takePicture(opts, executor, new ImageCapture.OnImageSavedCallback() {
            @Override
            public void onImageSaved(@NonNull ImageCapture.OutputFileResults r) {
                runOnUiThread(() -> {
                    capturing = false;
                    shutter.setEnabled(true);
                    lastFile = out;
                    session.add(out);
                    if (multi) {
                        // "Take several": keep shooting, and let Done finish the session.
                        taken++;
                        showCount();
                        Toast.makeText(K1CameraActivity.this, "Photo " + taken + " added", Toast.LENGTH_SHORT).show();
                    } else {
                        showReview(out);
                    }
                });
            }

            @Override
            public void onError(@NonNull ImageCaptureException e) {
                runOnUiThread(() -> {
                    capturing = false;
                    shutter.setEnabled(true);
                    fail("Could not take the photo.", e);
                });
            }
        });
    }

    private void showReview(File f) {
        reviewing = true;
        review.setImageURI(Uri.fromFile(f));
        review.setVisibility(View.VISIBLE);
        shutter.setVisibility(View.GONE);
        flip.setVisibility(View.GONE);
        retake.setVisibility(View.VISIBLE);
        use.setVisibility(View.VISIBLE);
        if (provider != null) provider.unbindAll();
    }

    private void retakePhoto() {
        reviewing = false;
        review.setVisibility(View.GONE);
        retake.setVisibility(View.GONE);
        use.setVisibility(View.GONE);
        shutter.setVisibility(View.VISIBLE);
        flip.setVisibility(View.VISIBLE);
        // The rejected shot is deleted rather than left behind in the cache.
        if (lastFile != null) {
            session.remove(lastFile);
            lastFile.delete();
        }
        lastFile = null;
        bind();
    }

    private void acceptPhoto() {
        if (lastFile == null) { cancel(); return; }
        finishWithResult();
    }

    private void finishWithResult() {
        Intent data = new Intent();
        String[] paths = new String[session.size()];
        for (int i = 0; i < session.size(); i++) paths[i] = session.get(i).getAbsolutePath();
        data.putExtra(EXTRA_PATHS, paths);
        data.putExtra(EXTRA_TAKEN, session.size());
        if (lastFile != null) data.setData(Uri.fromFile(lastFile));
        setResult(RESULT_OK, data);
        finish();
    }

    private void cancel() {
        // Nothing was handed to the chat, so the session's files must not stay in the cache.
        for (File f : session) f.delete();
        session.clear();
        setResult(RESULT_CANCELED);
        finish();
    }

    private void fail(String why, Exception e) {
        message.setText(why + (e != null && e.getMessage() != null ? "\n" + e.getMessage() : ""));
        message.setVisibility(View.VISIBLE);
    }

    // ------------------------------------------------------------------ lifecycle

    @Override
    public void onRequestPermissionsResult(int req, @NonNull String[] perms, @NonNull int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        if (req != REQ_PERM) return;
        if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) {
            startCamera();
        } else {
            // Denied: say so plainly and close, so the composer is never left waiting.
            Toast.makeText(this, "K1 needs camera access to take a photo. You can allow it in Android settings.", Toast.LENGTH_LONG).show();
            setResult(RESULT_CANCELED);
            finish();
        }
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean("front", front);
        out.putBoolean("flash", flashOn);
        out.putInt("taken", taken);
        String[] paths = new String[session.size()];
        for (int i = 0; i < session.size(); i++) paths[i] = session.get(i).getAbsolutePath();
        out.putStringArray("session", paths);
        if (lastFile != null) out.putString("last", lastFile.getAbsolutePath());
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (provider != null) provider.unbindAll();
        if (executor != null) executor.shutdownNow();
    }
}
