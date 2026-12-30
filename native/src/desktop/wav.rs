use crate::speech_plan::heading_pad;

pub struct WavPcm {
    pub sample_rate: u32,
    pub samples: Vec<i16>,
}

pub fn decode_wav(bytes: &[u8]) -> Result<WavPcm, String> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("The generated audio is not a WAV file.".into());
    }
    let mut offset = 12usize;
    let mut format = None;
    let mut data = None;
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let start = offset + 8;
        let end = start.checked_add(size).ok_or("Invalid WAV chunk size.")?;
        let chunk = bytes.get(start..end).ok_or("Incomplete WAV chunk.")?;
        if id == b"fmt " {
            if chunk.len() < 16 {
                return Err("Incomplete WAV format.".into());
            }
            let encoding = u16::from_le_bytes(chunk[0..2].try_into().unwrap());
            let channels = u16::from_le_bytes(chunk[2..4].try_into().unwrap());
            let rate = u32::from_le_bytes(chunk[4..8].try_into().unwrap());
            let bits = u16::from_le_bytes(chunk[14..16].try_into().unwrap());
            if encoding != 1 || bits != 16 {
                return Err("Expected 16-bit PCM speech audio.".into());
            }
            if channels == 0 || !(1..=384000).contains(&rate) {
                return Err("Invalid WAV channel count or sample rate.".into());
            }
            format = Some((rate, channels));
        } else if id == b"data" {
            data = Some(chunk);
        }
        offset = end + (size % 2);
    }
    let (sample_rate, channels) = format.ok_or("Missing WAV format.")?;
    let data = data.ok_or("The generated audio has no samples.")?;
    let frame_size = 2 * channels as usize;
    if data.is_empty() || data.len() % frame_size != 0 {
        return Err("Missing or incomplete WAV frames.".into());
    }
    let samples = data
        .chunks_exact(frame_size)
        .map(|frame| i16::from_le_bytes([frame[0], frame[1]]))
        .collect();
    Ok(WavPcm {
        sample_rate,
        samples,
    })
}

pub fn encode_wav(pcm: &WavPcm) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(44 + pcm.samples.len() * 2);
    let data_len = (pcm.samples.len() * 2) as u32;
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + data_len).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&pcm.sample_rate.to_le_bytes());
    bytes.extend_from_slice(&(pcm.sample_rate * 2).to_le_bytes());
    bytes.extend_from_slice(&2u16.to_le_bytes());
    bytes.extend_from_slice(&16u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_len.to_le_bytes());
    for sample in &pcm.samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    bytes
}

pub fn duration_seconds(pcm: &WavPcm) -> f64 {
    pcm.samples.len() as f64 / pcm.sample_rate.max(1) as f64
}

pub fn pad_heading(wav: &[u8], lead: f64, trail: f64) -> Result<(Vec<u8>, f64, f64), String> {
    let pcm = decode_wav(wav)?;
    let pad = heading_pad(lead, trail, pcm.sample_rate as f64);
    let mut samples = vec![0i16; pad.lead_frames as usize];
    samples.extend_from_slice(&pcm.samples);
    samples.extend(std::iter::repeat(0i16).take(pad.trail_frames as usize));
    let padded = WavPcm {
        sample_rate: pcm.sample_rate,
        samples,
    };
    let duration = duration_seconds(&padded);
    Ok((encode_wav(&padded), pad.padded_lead, duration))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_headers_cannot_trigger_out_of_bounds_reads_or_huge_padding() {
        let valid = encode_wav(&WavPcm {
            sample_rate: 24000,
            samples: vec![1, 2],
        });
        assert_eq!(decode_wav(&valid).unwrap().samples, [1, 2]);
        for offset in [16, 24, 40] {
            let mut bad = valid.clone();
            bad[offset..offset + 4].copy_from_slice(&u32::MAX.to_le_bytes());
            assert!(pad_heading(&bad, 0.4, 0.4).is_err());
        }
        let mut truncated = valid;
        truncated[12..16].copy_from_slice(b"JUNK");
        truncated[36..40].copy_from_slice(b"fmt ");
        truncated[40..44].copy_from_slice(&16u32.to_le_bytes());
        assert!(decode_wav(&truncated).is_err());
    }
}
