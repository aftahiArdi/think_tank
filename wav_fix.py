"""Float WAVs (what many DAWs export by default) don't play in Safari, so on an
iPhone the player never loads. Uploads in that format are rewritten as 16-bit
PCM WAV, which every browser plays; the original is kept on disk next to it.
"""
import os
import struct
import wave

import numpy as np

_FLOAT = 3
_EXTENSIBLE = 0xFFFE
# KSDATAFORMAT_SUBTYPE_IEEE_FLOAT starts with the format tag 3.
_FLOAT_GUID_TAIL = bytes.fromhex('000000001000800000aa00389b71')


def _chunks(path):
    """Yield (id, offset of payload, size) for each RIFF chunk of a WAV."""
    size = os.path.getsize(path)
    with open(path, 'rb') as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] != b'RIFF' or head[8:12] != b'WAVE':
            return
        pos = 12
        while pos + 8 <= size:
            f.seek(pos)
            cid, csize = struct.unpack('<4sI', f.read(8))
            # Streaming writers can leave the data size as 0 or 0xFFFFFFFF.
            if cid == b'data' and (csize == 0 or pos + 8 + csize > size):
                csize = size - pos - 8
            yield cid, pos + 8, csize
            pos += 8 + csize + (csize & 1)


def float_wav_format(path):
    """Return (channels, sample_rate, bits, data_offset, data_size) if the file is
    a float WAV, else None. Never raises on a malformed file."""
    try:
        fmt = None
        with open(path, 'rb') as f:
            for cid, off, csize in _chunks(path):
                if cid == b'fmt ' and csize >= 16:
                    f.seek(off)
                    raw = f.read(min(csize, 40))
                    tag, ch, rate, _, _, bits = struct.unpack('<HHIIHH', raw[:16])
                    if tag == _EXTENSIBLE and len(raw) >= 40:
                        sub = raw[24:40]
                        if struct.unpack('<H', sub[:2])[0] == _FLOAT and sub[2:] == _FLOAT_GUID_TAIL:
                            tag = _FLOAT
                    fmt = (tag, ch, rate, bits)
                elif cid == b'data' and fmt:
                    tag, ch, rate, bits = fmt
                    if tag == _FLOAT and bits in (32, 64) and ch > 0 and rate > 0:
                        return ch, rate, bits, off, csize
                    return None
    except (OSError, struct.error):
        return None
    return None


def convert_float_wav(src, dest, fmt):
    """Write src (a float WAV described by fmt) to dest as 16-bit PCM WAV."""
    ch, rate, bits, off, size = fmt
    dtype = '<f4' if bits == 32 else '<f8'
    frame = ch * (bits // 8)
    count = (size // frame) * ch
    samples = np.fromfile(src, dtype=dtype, count=count, offset=off)
    samples = np.nan_to_num(samples, nan=0.0, posinf=1.0, neginf=-1.0)
    pcm = np.round(np.clip(samples, -1.0, 1.0) * 32767).astype('<i2')
    tmp = dest + '.tmp'
    with wave.open(tmp, 'wb') as w:
        w.setnchannels(ch)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    os.replace(tmp, dest)
