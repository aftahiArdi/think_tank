"""Float WAV uploads are rewritten as 16-bit PCM so Safari (every iPhone browser)
can play them; PCM WAVs are left byte for byte."""
import io
import os
import sqlite3
import struct
import wave

import numpy as np
import pytest

import app as flask_app
import wav_fix
from test_tags import client  # noqa: F401  (pytest fixture)

H = {"X-Think-Tank-User": "tester"}


@pytest.fixture
def wav_client(client, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.chdir(tmp_path)  # uploads/ is relative to the working directory
    conn = sqlite3.connect(client._db_path)
    conn.execute("ALTER TABLE idea_media ADD COLUMN created_at TEXT")
    conn.execute("INSERT INTO ideas (id, content, timestamp, user_id) VALUES (7, 'beat', '2026-12-08 10:00:00', 1)")
    conn.commit()
    conn.close()
    return client


def _float_wav(samples, channels=2, rate=44100, bits=32, extensible=False, junk=True):
    data = np.asarray(samples, dtype='<f4' if bits == 32 else '<f8').tobytes()
    align = channels * bits // 8
    if extensible:
        guid = struct.pack('<H', 3) + bytes.fromhex('000000001000800000aa00389b71')
        fmt = struct.pack('<HHIIHHHHI', 0xFFFE, channels, rate, rate * align, align, bits, 22, bits, 3) + guid
    else:
        fmt = struct.pack('<HHIIHH', 3, channels, rate, rate * align, align, bits)
    body = b'WAVE'
    if junk:
        body += b'JUNK' + struct.pack('<I', 28) + bytes(28)
    body += b'fmt ' + struct.pack('<I', len(fmt)) + fmt
    body += b'data' + struct.pack('<I', len(data)) + data
    return b'RIFF' + struct.pack('<I', len(body)) + body


def _pcm_wav():
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(struct.pack('<4h', 0, 1000, -1000, 32767))
    return buf.getvalue()


def _upload(client, data, filename='beat.wav', content_type='audio/wav'):
    return client.post(
        "/upload",
        data={"idea_id": "7", "file": (io.BytesIO(data), filename, content_type)},
        content_type="multipart/form-data",
        headers=H,
    )


def _row(client):
    conn = sqlite3.connect(client._db_path)
    row = conn.execute("SELECT filename, media_type, file_size FROM idea_media").fetchone()
    conn.close()
    return row


@pytest.mark.parametrize("bits,extensible", [(32, False), (64, False), (32, True)])
def test_float_wav_is_stored_as_16bit_pcm(wav_client, bits, extensible):
    samples = [0.0, 0.5, -0.5, 1.0, -1.0, 2.0]  # 3 stereo frames; 2.0 clips
    original = _float_wav(samples, bits=bits, extensible=extensible)
    resp = _upload(wav_client, original)
    assert resp.status_code == 201
    filename, media_type, size = _row(wav_client)
    assert filename == 'tester/7_beat.wav' and media_type == 'audio'
    path = os.path.join('uploads', filename)
    assert size == os.path.getsize(path)
    with wave.open(path) as w:
        assert (w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()) == (2, 2, 44100, 3)
        pcm = struct.unpack('<6h', w.readframes(3))
    assert pcm == (0, 16384, -16384, 32767, -32767, 32767)
    with open('uploads/tester/7_beat.float.wav', 'rb') as f:
        assert f.read() == original


def test_pcm_wav_is_left_alone(wav_client):
    original = _pcm_wav()
    assert _upload(wav_client, original).status_code == 201
    with open('uploads/tester/7_beat.wav', 'rb') as f:
        assert f.read() == original
    assert not os.path.exists('uploads/tester/7_beat.float.wav')


def test_garbage_wav_is_kept_as_uploaded(wav_client):
    assert _upload(wav_client, b'RIFF\x00\x00\x00\x00WAVEnonsense').status_code == 201
    with open('uploads/tester/7_beat.wav', 'rb') as f:
        assert f.read() == b'RIFF\x00\x00\x00\x00WAVEnonsense'


def test_streaming_data_size_is_read_to_end_of_file(tmp_path):
    raw = bytearray(_float_wav([0.25, -0.25], channels=1, junk=False))
    raw[raw.index(b'data') + 4:raw.index(b'data') + 8] = struct.pack('<I', 0xFFFFFFFF)
    src = tmp_path / 'in.wav'
    src.write_bytes(bytes(raw))
    fmt = wav_fix.float_wav_format(str(src))
    assert fmt and fmt[4] == 8
    wav_fix.convert_float_wav(str(src), str(tmp_path / 'out.wav'), fmt)
    with wave.open(str(tmp_path / 'out.wav')) as w:
        assert struct.unpack('<2h', w.readframes(2)) == (8192, -8192)


def test_upload_still_works_if_conversion_fails(wav_client, monkeypatch):
    def boom(*a):
        raise RuntimeError('disk full')
    monkeypatch.setattr(flask_app._wav_fix, 'convert_float_wav', boom)
    original = _float_wav([0.1, 0.2])
    assert _upload(wav_client, original).status_code == 201
    with open('uploads/tester/7_beat.wav', 'rb') as f:
        assert f.read() == original
