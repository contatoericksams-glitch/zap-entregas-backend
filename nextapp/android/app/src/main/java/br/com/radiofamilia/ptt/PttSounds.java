package br.com.radiofamilia.ptt;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.SoundPool;
import android.util.SparseIntArray;
import java.util.HashSet;
import java.util.Set;

final class PttSounds {
    private final SparseIntArray samples = new SparseIntArray();
    private final Set<Integer> loaded = new HashSet<>();
    private final SoundPool pool;
    private boolean released;

    PttSounds(Context context) {
        pool = new SoundPool.Builder()
                .setMaxStreams(1)
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build())
                .build();
        pool.setOnLoadCompleteListener(this::onLoadComplete);
        for (int resource : new int[]{R.raw.ptt_start, R.raw.ptt_end, R.raw.ptt_receive,
                R.raw.ptt_busy, R.raw.ptt_error}) {
            samples.put(resource, pool.load(context, resource, 1));
        }
    }

    private synchronized void onLoadComplete(SoundPool soundPool, int sample, int status) {
        if (!released && status == 0) loaded.add(sample);
    }

    synchronized boolean play(int resource) {
        int sample = samples.get(resource);
        return !released && loaded.contains(sample)
                && pool.play(sample, 0.65f, 0.65f, 1, 0, 1f) != 0;
    }

    synchronized void release() {
        released = true;
        pool.release();
    }
}
