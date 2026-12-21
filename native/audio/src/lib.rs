//! Streaming capture conversion. All storage is allocated before the device starts.
//! The only output is a sequence of 20 ms mono PCM packets.
#![forbid(unsafe_code)]

use std::f64::consts::PI;

pub const RATE: u32 = 16_000;
pub const FRAME: usize = 320;
pub const PACKET: usize = 8 + FRAME * 2;
const PHASES: usize = 64;

pub struct Converter {
    rate: u32,
    remainder: u32,
    history: Vec<f32>,
    filters: Vec<Vec<f32>>,
    cursor: usize,
    frame: [u8; PACKET],
    written: usize,
    sequence: u32,
}

impl Converter {
    pub fn new(rate: u32) -> Result<Self, &'static str> {
        if !(8_000..=384_000).contains(&rate) {
            return Err("Choose a device between 8 kHz and 384 kHz.");
        }
        // Fractional-delay low-pass filter. Scale the kernel for high-rate mixers.
        let taps = 32 * rate.div_ceil(RATE) as usize;
        let cutoff = 0.43 * f64::from(rate.min(RATE)) / f64::from(rate);
        let filters = (0..=PHASES)
            .map(|phase| {
                let mut coeffs = Vec::with_capacity(taps);
                for i in 0..taps {
                    let x = i as f64 - (taps - 1) as f64 / 2.0 - phase as f64 / PHASES as f64;
                    let a = 2.0 * PI * i as f64 / (taps - 1) as f64;
                    let window = 0.42 - 0.5 * a.cos() + 0.08 * (2.0 * a).cos();
                    let h = if x.abs() < 1e-12 {
                        2.0 * cutoff
                    } else {
                        (2.0 * PI * cutoff * x).sin() / (PI * x)
                    };
                    coeffs.push((h * window) as f32);
                }
                let total: f32 = coeffs.iter().sum();
                for k in &mut coeffs {
                    *k /= total;
                }
                coeffs
            })
            .collect();
        let mut frame = [0; PACKET];
        frame[..4].copy_from_slice(b"CKA1");
        Ok(Self {
            rate,
            remainder: 0,
            history: vec![0.0; 2 * taps],
            filters,
            cursor: 0,
            frame,
            written: 0,
            sequence: 0,
        })
    }

    pub fn push(&mut self, mono: f32, mut emit: impl FnMut([u8; PACKET])) {
        let n = self.history.len() / 2;
        self.cursor = if self.cursor == 0 {
            n - 1
        } else {
            self.cursor - 1
        };
        let sample = if mono.is_finite() {
            mono.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        self.history[self.cursor] = sample;
        self.history[self.cursor + n] = sample;
        self.remainder += RATE;
        while self.remainder >= self.rate {
            self.remainder -= self.rate;
            let phase = ((self.remainder * PHASES as u32 + RATE / 2) / RATE) as usize;
            let value: f32 = self.history[self.cursor..self.cursor + n]
                .iter()
                .zip(&self.filters[phase])
                .map(|(v, k)| v * k)
                .sum();
            let at = 8 + self.written * 2;
            let pcm = (value * 32768.0).round() as i16;
            self.frame[at..at + 2].copy_from_slice(&pcm.to_le_bytes());
            self.written += 1;
            if self.written == FRAME {
                self.frame[4..8].copy_from_slice(&self.sequence.to_le_bytes());
                self.sequence = self.sequence.wrapping_add(1);
                self.written = 0;
                emit(self.frame);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(rate: u32, input: impl Iterator<Item = f32>) -> Vec<i16> {
        let mut converter = Converter::new(rate).unwrap();
        let mut output = Vec::new();
        for sample in input {
            converter.push(sample, |packet| {
                assert_eq!(&packet[..4], b"CKA1");
                let seq = u32::from_le_bytes(packet[4..8].try_into().unwrap());
                assert_eq!(seq as usize * FRAME, output.len());
                output.extend(
                    packet[8..]
                        .chunks_exact(2)
                        .map(|p| i16::from_le_bytes([p[0], p[1]])),
                );
            });
        }
        output
    }

    #[test]
    fn exact_packet_counts_and_dc_gain() {
        for rate in [8000, 16000, 44100, 48000, 96000] {
            let samples = convert(rate, (0..rate).map(|_| 0.5));
            assert_eq!(samples.len(), RATE as usize);
            assert!(samples[100..].iter().all(|&s| (s - 16384).abs() <= 1));
        }
    }

    #[test]
    fn rejects_out_of_band_sound_before_decimation() {
        let rms = |hz: f64| {
            let signal = (0..48000).map(|i| (2.0 * PI * hz * i as f64 / 48000.0).sin() as f32);
            let samples = convert(48000, signal);
            let power: f64 = samples[320..].iter().map(|s| f64::from(*s).powi(2)).sum();
            (power / (samples.len() - 320) as f64).sqrt()
        };
        assert!(rms(1000.0) > 22000.0);
        assert!(rms(12000.0) < 30.0);
    }

    #[test]
    fn silence_and_bad_input_are_safe() {
        assert!(Converter::new(0).is_err());
        assert!(Converter::new(u32::MAX).is_err());
        let out = convert(48000, (0..960).map(|_| f32::NAN));
        assert_eq!(out, vec![0; FRAME]);
    }
}
