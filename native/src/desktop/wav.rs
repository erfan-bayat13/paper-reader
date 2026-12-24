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
    let mut sample_rate = 24000u32;
    let mut bits = 16u16;
    let mut channels = 1u16;
    let mut data = None;
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let start = offset + 8;
        let end = start.saturating_add(size).min(bytes.len());
        if id == b"fmt " && size >= 16 {
            channels = u16::from_le_bytes(bytes[start + 2..start + 4].try_into().unwrap());
            sample_rate = u32::from_le_bytes(bytes[start + 4..start + 8].try_into().unwrap());
            bits = u16::from_le_bytes(bytes[start + 14..start + 16].try_into().unwrap());
        } else if id == b"data" {
            data = Some(&bytes[start..end]);
        }
        offset = end + (size % 2);
    }
    let data = data.ok_or_else(|| "The generated audio has no samples.".to_string())?;
    if bits != 16 {
        return Err("Only 16-bit speech audio is supported in the Rust window.".into());
    }
    let mut samples = Vec::with_capacity(data.len() / 2);
    let mut index = 0;
    while index + 1 < data.len() {
        samples.push(i16::from_le_bytes([data[index], data[index + 1]]));
        index += 2;
    }
    if channels > 1 {
        samples = samples
            .chunks(channels as usize)
            .map(|frame| frame[0])
            .collect();
    }
    Ok(WavPcm {
        sample_rate: sample_rate.max(1),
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
