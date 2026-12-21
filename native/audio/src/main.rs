//! Private pipe worker. stdout is either a device list or framed PCM, never both.
#![forbid(unsafe_code)]

use churchkit_audio::{Converter, PACKET};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig};
use serde_json::json;
use std::error::Error;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::Arc;
use std::time::Duration;

type Result<T> = std::result::Result<T, Box<dyn Error>>;
type Packet = [u8; PACKET];

fn open<T>(
    device: &Device,
    config: &StreamConfig,
    tx: SyncSender<Packet>,
    failed: Arc<AtomicBool>,
) -> Result<Stream>
where
    T: SizedSample + Send + 'static,
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels);
    if channels == 0 {
        return Err("The input has no audio channels.".into());
    }
    let mut converter = Converter::new(config.sample_rate)?;
    let closed = failed.clone();
    Ok(device.build_input_stream(
        config,
        move |input: &[T], _| {
            for row in input.chunks_exact(channels) {
                let mono = row.iter().map(|&x| f32::from_sample(x)).sum::<f32>() / channels as f32;
                converter.push(mono, |packet| {
                    // Never wait on disk, the UI, a pipe or a slow listener in this callback.
                    // A full queue drops one packet. The next sequence number reports the gap.
                    if let Err(TrySendError::Disconnected(_)) = tx.try_send(packet) {
                        closed.store(true, Ordering::Release);
                    }
                });
            }
        },
        move |_| failed.store(true, Ordering::Release),
        None,
    )?)
}

fn capture(id: &str) -> Result<()> {
    let device = cpal::default_host()
        .input_devices()?
        .find(|d| d.id().is_ok_and(|v| v.to_string() == id))
        .ok_or("That input is no longer available. Refresh audio devices.")?;
    let supported = device.default_input_config()?;
    let config = supported.config();
    let (tx, rx) = mpsc::sync_channel(10);
    let failed = Arc::new(AtomicBool::new(false));
    let stream = match supported.sample_format() {
        SampleFormat::F32 => open::<f32>(&device, &config, tx, failed.clone())?,
        SampleFormat::I16 => open::<i16>(&device, &config, tx, failed.clone())?,
        SampleFormat::I24 => open::<cpal::I24>(&device, &config, tx, failed.clone())?,
        SampleFormat::I32 => open::<i32>(&device, &config, tx, failed.clone())?,
        SampleFormat::U16 => open::<u16>(&device, &config, tx, failed.clone())?,
        other => {
            return Err(format!("Unsupported input format {other:?}. Choose PCM or float.").into())
        }
    };
    // The parent owns the microphone lease. Losing the parent pipe must close it.
    std::thread::spawn(|| {
        let _ = io::stdin().read(&mut [0u8; 1]);
        std::process::exit(0);
    });
    stream.play()?;
    let mut out = io::stdout().lock();
    while !failed.load(Ordering::Acquire) {
        let frame = rx
            .recv_timeout(Duration::from_secs(3))
            .map_err(|_| "No audio from the selected input. Reconnect it and retry.")?;
        out.write_all(&frame)?;
        out.flush()?;
    }
    Err("The audio device disconnected. Refresh devices and try again.".into())
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("list") if args.len() == 1 => {
            let host = cpal::default_host();
            let default = host.default_input_device().and_then(|d| d.id().ok());
            let devices: Vec<_> = host.input_devices()?.filter_map(|device| {
                let id = device.id().ok()?;
                let desc = device.description().ok()?;
                Some(json!({"id":id.to_string(), "name":desc.name(), "preferred":Some(&id)==default.as_ref()}))
            }).collect();
            println!("{}", serde_json::to_string(&devices)?);
            Ok(())
        }
        Some("capture") if args.len() == 2 => capture(&args[1]),
        // Deterministic, hardware-free test of the production wire format.
        Some("self-test") if args.len() == 1 => {
            let mut converter = Converter::new(48000)?;
            let mut frames = Vec::new();
            for i in 0..48000 {
                let v = (std::f32::consts::TAU * 440.0 * i as f32 / 48000.0).sin();
                converter.push(v * 0.5, |packet| frames.push(packet));
            }
            let mut out = io::stdout().lock();
            for frame in frames {
                out.write_all(&frame)?;
            }
            Ok(())
        }
        _ => Err("Use list, capture <device-id> or self-test.".into()),
    }
}
