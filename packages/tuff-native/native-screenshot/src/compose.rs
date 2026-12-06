use std::collections::{HashMap, HashSet};
use std::io::Cursor;

use image::{DynamicImage, ImageFormat, ImageReader, Rgba, RgbaImage, imageops};
use serde::Deserialize;
use serde_json::Value;
use tuff_native_core::{InputAttachment, ProtocolError};

use crate::error::ScreenshotError;
use crate::limits::ScreenshotLimits;
use crate::model::{AxisScale, GlobalDipRect, PixelSize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposeInput {
    generation: String,
    rect: GlobalDipRect,
    sources: Vec<ComposeSource>,
    #[serde(default)]
    effects: ComposeEffects,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposeSource {
    global_rect: GlobalDipRect,
    image_parts: Vec<ComposePart>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposePart {
    attachment_id: String,
    offset: u64,
    byte_length: u64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposeEffects {
    #[serde(default)]
    border: bool,
    #[serde(default)]
    shadow: bool,
    #[serde(default)]
    corner_radius: f64,
}

#[derive(Debug)]
pub struct ComposedCapture {
    pub generation: String,
    pub global_rect: GlobalDipRect,
    pub output_scale: AxisScale,
    pub width: u32,
    pub height: u32,
    pub png_bytes: Vec<u8>,
}

pub fn compose_region(
    payload: Value,
    attachments: Vec<InputAttachment>,
    limits: ScreenshotLimits,
) -> Result<ComposedCapture, ProtocolError> {
    let input: ComposeInput = serde_json::from_value(payload)
        .map_err(|_| ScreenshotError::InvalidRegion.to_protocol_error())?;
    if !input.effects.corner_radius.is_finite()
        || input.effects.corner_radius < 0.0
        || input.effects.corner_radius > 128.0
    {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    if input.generation.is_empty()
        || input.generation.len() > 128
        || input.sources.is_empty()
        || input.sources.len() > limits.max_displays()
        || attachments.is_empty()
    {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }

    let attachment_map: HashMap<&str, &InputAttachment> = attachments
        .iter()
        .map(|attachment| (attachment.descriptor.id.as_str(), attachment))
        .collect();
    // Every attachment any source names, whether or not that source ends up intersecting the
    // requested rect. The post-loop check below uses this rather than `used_attachments`, which
    // only records what was actually decoded.
    let referenced_attachments: HashSet<&str> = input
        .sources
        .iter()
        .flat_map(|source| {
            source
                .image_parts
                .iter()
                .map(|part| part.attachment_id.as_str())
        })
        .collect();
    let unreferenced = attachments
        .iter()
        .any(|attachment| !referenced_attachments.contains(attachment.descriptor.id.as_str()));

    let mut used_attachments = HashSet::new();
    let mut decoded_sources = Vec::with_capacity(input.sources.len());
    let mut working_set_bytes: u64 = 0;
    let mut output_scale = AxisScale::new(limits.min_output_scale(), limits.min_output_scale())
        .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;

    for source in input.sources {
        let Some(intersection) = source.global_rect.intersection(input.rect) else {
            continue;
        };
        let png_bytes = assemble_source(
            &source.image_parts,
            &attachment_map,
            &mut used_attachments,
            limits,
        )?;
        // Budget the decoded bitmaps before allocating any of them. The header is read on its own
        // because a PNG's compression ratio has no lower bound: `max_packet_attachment_bytes`
        // bounds the *compressed* attachment, and `max_static_output_pixels` bounds only the final
        // canvas, so neither one bounds what the decoder is about to allocate. Checking after the
        // decode would just report a blow-up that already happened. Every other capture path
        // budgets this (backend/xcap.rs, backend/macos/actor.rs, region_plan.rs); this one did not.
        let (source_width, source_height) =
            ImageReader::with_format(Cursor::new(&png_bytes), ImageFormat::Png)
                .into_dimensions()
                .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;
        working_set_bytes = u64::from(source_width)
            .checked_mul(u64::from(source_height))
            .and_then(|pixels| pixels.checked_mul(4))
            .and_then(|bytes| working_set_bytes.checked_add(bytes))
            .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
        if working_set_bytes > limits.max_static_working_set_bytes() {
            return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
        }
        let image = image::load_from_memory_with_format(&png_bytes, ImageFormat::Png)
            .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?
            .into_rgba8();
        let source_scale = AxisScale::new(
            f64::from(image.width()) / source.global_rect.width(),
            f64::from(image.height()) / source.global_rect.height(),
        )
        .map_err(|_| ScreenshotError::InvalidRegion.to_protocol_error())?;
        output_scale = output_scale.maximum(source_scale);
        decoded_sources.push((source.global_rect, intersection, source_scale, image));
    }

    // Requiring every attachment to have been *decoded* made the skip branch above unreachable: a
    // source that does not intersect the rect never consumes its attachments, so freezing three
    // displays and composing a region across two of them failed the whole request with
    // SCREENSHOT_INVALID_REGION (#847). What the check is for - refusing payload no source asked
    // for - is preserved by testing against the referenced set instead.
    if decoded_sources.is_empty() || unreferenced {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    let output_size = PixelSize::new(
        scaled_edge(input.rect.width(), output_scale.x())?,
        scaled_edge(input.rect.height(), output_scale.y())?,
    )
    .map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?;
    if output_size
        .pixel_count()
        .map_err(|_| ScreenshotError::OutputTooLarge.to_protocol_error())?
        > limits.max_static_output_pixels()
    {
        return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
    }

    let mut canvas = RgbaImage::new(output_size.width(), output_size.height());
    for (source_rect, intersection, source_scale, source_image) in decoded_sources {
        let source_left = scaled_offset(intersection.x() - source_rect.x(), source_scale.x())?;
        let source_top = scaled_offset(intersection.y() - source_rect.y(), source_scale.y())?;
        let source_right = scaled_offset(intersection.right() - source_rect.x(), source_scale.x())?;
        let source_bottom =
            scaled_offset(intersection.bottom() - source_rect.y(), source_scale.y())?;
        let source_width = source_right.saturating_sub(source_left);
        let source_height = source_bottom.saturating_sub(source_top);
        if source_width == 0 || source_height == 0 {
            continue;
        }
        let cropped = imageops::crop_imm(
            &source_image,
            source_left,
            source_top,
            source_width,
            source_height,
        )
        .to_image();

        let destination_left = scaled_offset(intersection.x() - input.rect.x(), output_scale.x())?;
        let destination_top = scaled_offset(intersection.y() - input.rect.y(), output_scale.y())?;
        let destination_right =
            scaled_offset(intersection.right() - input.rect.x(), output_scale.x())?;
        let destination_bottom =
            scaled_offset(intersection.bottom() - input.rect.y(), output_scale.y())?;
        let destination_width = destination_right.saturating_sub(destination_left);
        let destination_height = destination_bottom.saturating_sub(destination_top);
        if destination_width == 0 || destination_height == 0 {
            continue;
        }
        let rendered =
            if cropped.width() == destination_width && cropped.height() == destination_height {
                cropped
            } else {
                imageops::resize(
                    &cropped,
                    destination_width,
                    destination_height,
                    imageops::FilterType::Lanczos3,
                )
            };
        imageops::replace(
            &mut canvas,
            &rendered,
            i64::from(destination_left),
            i64::from(destination_top),
        );
    }

    apply_effects(&mut canvas, &input.effects, output_scale);
    let mut png_bytes = Vec::new();
    DynamicImage::ImageRgba8(canvas)
        .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|_| ScreenshotError::BackendFailed.to_protocol_error())?;
    Ok(ComposedCapture {
        generation: input.generation,
        global_rect: input.rect,
        output_scale,
        width: output_size.width(),
        height: output_size.height(),
        png_bytes,
    })
}

fn assemble_source(
    parts: &[ComposePart],
    attachment_map: &HashMap<&str, &InputAttachment>,
    used_attachments: &mut HashSet<String>,
    limits: ScreenshotLimits,
) -> Result<Vec<u8>, ProtocolError> {
    if parts.is_empty() || parts.len() > tuff_native_core::MAX_ATTACHMENT_COUNT {
        return Err(ScreenshotError::InvalidRegion.to_protocol_error());
    }
    let mut bytes = Vec::new();
    let mut expected_offset = 0_u64;
    for part in parts {
        if part.offset != expected_offset || part.byte_length == 0 {
            return Err(ScreenshotError::InvalidRegion.to_protocol_error());
        }
        let attachment = attachment_map
            .get(part.attachment_id.as_str())
            .ok_or_else(|| ScreenshotError::InvalidRegion.to_protocol_error())?;
        if !used_attachments.insert(part.attachment_id.clone())
            || attachment.descriptor.media_type.as_deref() != Some("image/png")
            || u64::try_from(attachment.data.len()).ok() != Some(part.byte_length)
        {
            return Err(ScreenshotError::InvalidRegion.to_protocol_error());
        }
        expected_offset = expected_offset
            .checked_add(part.byte_length)
            .ok_or_else(|| ScreenshotError::OutputTooLarge.to_protocol_error())?;
        if expected_offset > limits.max_packet_attachment_bytes() {
            return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
        }
        bytes.extend_from_slice(&attachment.data);
    }
    Ok(bytes)
}

fn scaled_edge(points: f64, scale: f64) -> Result<u32, ProtocolError> {
    checked_pixel((points * scale).ceil())
}

fn scaled_offset(points: f64, scale: f64) -> Result<u32, ProtocolError> {
    checked_pixel((points * scale).round())
}

fn checked_pixel(value: f64) -> Result<u32, ProtocolError> {
    if !value.is_finite() || value < 0.0 || value > f64::from(u32::MAX) {
        return Err(ScreenshotError::OutputTooLarge.to_protocol_error());
    }
    Ok(value as u32)
}

fn apply_effects(canvas: &mut RgbaImage, effects: &ComposeEffects, scale: AxisScale) {
    let width = canvas.width();
    let height = canvas.height();
    if width == 0 || height == 0 {
        return;
    }

    let max_scale = scale.x().max(scale.y()).max(1.0);
    let thickness = max_scale.ceil() as u32;
    let min_dim = width.min(height);
    let max_radius = f64::from(min_dim) / 2.0;
    let radius = if effects.corner_radius > 0.0 {
        (effects.corner_radius * max_scale).min(max_radius)
    } else {
        0.0
    };
    let shadow_depth = if effects.shadow {
        f64::from(thickness.saturating_mul(4).min(min_dim / 3))
    } else {
        0.0
    };
    let border_width = if effects.border {
        f64::from(thickness.min(min_dim / 2 + 1))
    } else {
        0.0
    };

    if shadow_depth <= 0.0 && border_width <= 0.0 && radius <= 0.0 {
        return;
    }

    let margin = (radius.ceil() as u32)
        .max(shadow_depth.ceil() as u32)
        .max(border_width.ceil() as u32)
        .saturating_add(2);
    let half_w = f64::from(width) / 2.0;
    let half_h = f64::from(height) / 2.0;

    for y in 0..height {
        let in_y_band = y < margin || y >= height.saturating_sub(margin);
        if in_y_band {
            for x in 0..width {
                apply_effects_pixel(
                    canvas.get_pixel_mut(x, y),
                    f64::from(x) + 0.5,
                    f64::from(y) + 0.5,
                    half_w,
                    half_h,
                    radius,
                    shadow_depth,
                    border_width,
                );
            }
        } else {
            let left_end = margin.min(width);
            for x in 0..left_end {
                apply_effects_pixel(
                    canvas.get_pixel_mut(x, y),
                    f64::from(x) + 0.5,
                    f64::from(y) + 0.5,
                    half_w,
                    half_h,
                    radius,
                    shadow_depth,
                    border_width,
                );
            }
            let right_start = width.saturating_sub(margin).max(left_end);
            for x in right_start..width {
                apply_effects_pixel(
                    canvas.get_pixel_mut(x, y),
                    f64::from(x) + 0.5,
                    f64::from(y) + 0.5,
                    half_w,
                    half_h,
                    radius,
                    shadow_depth,
                    border_width,
                );
            }
        }
    }
}

/// Signed distance from a rounded rectangle covering `[0, 2*half_w] x [0, 2*half_h]`.
/// Negative inside, zero on the perimeter, positive outside.
fn rounded_rect_sdf(px: f64, py: f64, half_w: f64, half_h: f64, radius: f64) -> f64 {
    let qx = (px - half_w).abs() - (half_w - radius);
    let qy = (py - half_h).abs() - (half_h - radius);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - radius
}

#[allow(clippy::too_many_arguments)]
fn apply_effects_pixel(
    pixel: &mut Rgba<u8>,
    px: f64,
    py: f64,
    half_w: f64,
    half_h: f64,
    radius: f64,
    shadow_depth: f64,
    border_width: f64,
) {
    let sdf = rounded_rect_sdf(px, py, half_w, half_h, radius);
    let outer_coverage = if radius > 0.0 {
        (0.5 - sdf).clamp(0.0, 1.0)
    } else {
        1.0
    };
    if outer_coverage <= 0.0 {
        *pixel = Rgba([0, 0, 0, 0]);
        return;
    }

    let inward = -sdf;
    if shadow_depth > 0.0 && inward > 0.0 && inward < shadow_depth {
        let t = (1.0 - inward / shadow_depth).clamp(0.0, 1.0);
        let alpha = (t * t * 24.0).round().clamp(0.0, 24.0) as u8;
        if alpha > 0 {
            blend_pixel(pixel, Rgba([0, 0, 0, alpha]));
        }
    }

    if border_width > 0.0 && inward < border_width + 0.5 {
        let inner_coverage = (border_width + 0.5 - inward).clamp(0.0, 1.0);
        let alpha = (216.0 * inner_coverage).round().clamp(0.0, 216.0) as u8;
        if alpha > 0 {
            blend_pixel(pixel, Rgba([148, 163, 184, alpha]));
        }
    }

    if radius > 0.0 && outer_coverage < 1.0 {
        let next_alpha = (f64::from(pixel[3]) * outer_coverage)
            .round()
            .clamp(0.0, 255.0) as u8;
        if next_alpha == 0 {
            *pixel = Rgba([0, 0, 0, 0]);
        } else {
            pixel[3] = next_alpha;
        }
    }
}

fn blend_pixel(destination: &mut Rgba<u8>, source: Rgba<u8>) {
    let alpha = u16::from(source[3]);
    let inverse = 255_u16.saturating_sub(alpha);
    for channel in 0..3 {
        destination[channel] = ((u16::from(source[channel]) * alpha
            + u16::from(destination[channel]) * inverse)
            / 255) as u8;
    }
    destination[3] = destination[3].max(source[3]);
}

#[cfg(test)]
mod tests {
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use serde_json::json;
    use tuff_native_core::{AttachmentDescriptor, InputAttachment, ProtocolError};

    use super::{ComposedCapture, compose_region};
    use crate::limits::ScreenshotLimits;

    fn png(color: [u8; 4], width: u32, height: u32) -> Vec<u8> {
        let image = RgbaImage::from_pixel(width, height, Rgba(color));
        let mut bytes = Vec::new();
        DynamicImage::ImageRgba8(image)
            .write_to(&mut std::io::Cursor::new(&mut bytes), ImageFormat::Png)
            .unwrap();
        bytes
    }

    fn attachment(id: &str, data: Vec<u8>) -> InputAttachment {
        InputAttachment {
            descriptor: AttachmentDescriptor {
                id: id.to_string(),
                index: 0,
                byte_length: data.len() as u64,
                media_type: Some("image/png".to_string()),
                purpose: Some("frozen-display".to_string()),
            },
            data,
        }
    }

    #[test]
    fn composes_negative_origin_displays_at_native_max_scale() {
        let left = attachment("source:0", png([255, 0, 0, 255], 2, 2));
        let right = attachment("source:1", png([0, 0, 255, 255], 2, 2));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": -1.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [
                    {
                        "globalRect": { "x": -1.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": left.data.len() }]
                    },
                    {
                        "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:1", "offset": 0, "byteLength": right.data.len() }]
                    }
                ]
            }),
            vec![left, right],
            ScreenshotLimits::default(),
        )
        .unwrap();
        assert_eq!((result.width, result.height), (4, 2));
        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(image.get_pixel(0, 0).0, [255, 0, 0, 255]);
        assert_eq!(image.get_pixel(3, 0).0, [0, 0, 255, 255]);
    }

    /// Three frozen displays, a region covering two of them. The third source hits the
    /// non-intersecting `continue`, so its attachment is never decoded — and requiring every
    /// attachment to have been decoded failed the whole request (#847).
    #[test]
    fn composes_across_a_subset_of_frozen_displays() {
        let left = attachment("source:0", png([255, 0, 0, 255], 2, 2));
        let right = attachment("source:1", png([0, 0, 255, 255], 2, 2));
        let far = attachment("source:2", png([0, 255, 0, 255], 2, 2));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [
                    {
                        "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": left.data.len() }]
                    },
                    {
                        "globalRect": { "x": 1.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:1", "offset": 0, "byteLength": right.data.len() }]
                    },
                    {
                        "globalRect": { "x": 50.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:2", "offset": 0, "byteLength": far.data.len() }]
                    }
                ]
            }),
            vec![left, right, far],
            ScreenshotLimits::default(),
        )
        .unwrap();

        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(image.get_pixel(0, 0).0, [255, 0, 0, 255]);
        assert_eq!(image.get_pixel(3, 0).0, [0, 0, 255, 255]);
    }

    /// The half the old check was actually guarding, and which must survive the fix: payload no
    /// source ever names is still refused.
    #[test]
    fn rejects_an_attachment_no_source_references() {
        let used = attachment("source:0", png([255, 0, 0, 255], 1, 1));
        let stray = attachment("source:stray", png([0, 255, 0, 255], 1, 1));
        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": used.data.len() }]
                }]
            }),
            vec![used, stray],
            ScreenshotLimits::default(),
        )
        .unwrap_err();

        assert_eq!(error.code, "SCREENSHOT_INVALID_REGION");
    }

    /// A request whose sources all miss the rect has nothing to compose, so it stays an error -
    /// otherwise "skipped sources are fine" would quietly mean "an empty canvas is fine".
    #[test]
    fn rejects_a_region_no_source_intersects() {
        let far = attachment("source:0", png([0, 255, 0, 255], 1, 1));
        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 50.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": far.data.len() }]
                }]
            }),
            vec![far],
            ScreenshotLimits::default(),
        )
        .unwrap_err();

        assert_eq!(error.code, "SCREENSHOT_INVALID_REGION");
    }

    #[test]
    fn keeps_uncovered_regions_transparent() {
        let source = attachment("source:0", png([10, 20, 30, 255], 1, 1));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": source.data.len() }]
                }]
            }),
            vec![source],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(image.get_pixel(1, 0).0, [0, 0, 0, 0]);
    }

    /// Two 2x2 sources, so the budget is crossed by the *sum* rather than by either one alone.
    fn compose_two_small_sources(
        limits: ScreenshotLimits,
    ) -> Result<ComposedCapture, ProtocolError> {
        let left = attachment("source:0", png([255, 0, 0, 255], 2, 2));
        let right = attachment("source:1", png([0, 0, 255, 255], 2, 2));
        compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": -1.0, "y": 0.0, "width": 2.0, "height": 1.0 },
                "sources": [
                    {
                        "globalRect": { "x": -1.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": left.data.len() }]
                    },
                    {
                        "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                        "imageParts": [{ "attachmentId": "source:1", "offset": 0, "byteLength": right.data.len() }]
                    }
                ]
            }),
            vec![left, right],
            limits,
        )
    }

    /// 2 * (2 * 2 px * 4 bytes) = 32 bytes of decoded bitmap held at once.
    const TWO_SMALL_SOURCES_BYTES: u64 = 32;

    #[test]
    fn rejects_sources_whose_decoded_bytes_exceed_the_working_set() {
        let limits = ScreenshotLimits::default()
            .with_static_working_set_bytes_for_test(TWO_SMALL_SOURCES_BYTES - 1);
        let error = compose_two_small_sources(limits).unwrap_err();
        assert_eq!(error.code, "SCREENSHOT_OUTPUT_TOO_LARGE");
    }

    #[test]
    fn composes_when_the_working_set_budget_is_exactly_met() {
        // The control for the test above: without it, an always-reject budget would look correct.
        let limits = ScreenshotLimits::default()
            .with_static_working_set_bytes_for_test(TWO_SMALL_SOURCES_BYTES);
        let result = compose_two_small_sources(limits).unwrap();
        assert_eq!((result.width, result.height), (4, 2));
    }

    #[test]
    fn budgets_the_decoded_size_rather_than_the_compressed_attachment() {
        // A solid 512x512 PNG compresses to a few hundred bytes and decodes to 1 MiB. This is the
        // gap `max_packet_attachment_bytes` cannot close, and the reason the budget has to be
        // spent against the decoded dimensions.
        let source = attachment("source:0", png([7, 7, 7, 255], 512, 512));
        let compressed = source.data.len() as u64;
        let decoded = 512 * 512 * 4;
        let limits = ScreenshotLimits::default().with_static_working_set_bytes_for_test(64 * 1024);
        assert!(
            compressed < limits.max_packet_attachment_bytes(),
            "the attachment budget must be the one that lets this through: {compressed} bytes"
        );
        assert!(compressed < 64 * 1024 && decoded > 64 * 1024);

        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": source.data.len() }]
                }]
            }),
            vec![source],
            limits,
        )
        .unwrap_err();
        assert_eq!(error.code, "SCREENSHOT_OUTPUT_TOO_LARGE");
    }

    #[test]
    fn rejects_non_contiguous_or_reused_attachment_parts() {
        let source = attachment("source:0", png([10, 20, 30, 255], 1, 1));
        let error = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 1, "byteLength": source.data.len() }]
                }]
            }),
            vec![source],
            ScreenshotLimits::default(),
        )
        .unwrap_err();
        assert_eq!(error.code, "SCREENSHOT_INVALID_REGION");
    }

    #[test]
    fn anti_aliases_rounded_corners_and_clears_transparent_rgb() {
        let source = attachment("source:0", png([255, 255, 255, 255], 40, 40));
        let result = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": source.data.len() }]
                }],
                "effects": { "cornerRadius": 10.0 }
            }),
            vec![source],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let image = image::load_from_memory(&result.png_bytes)
            .unwrap()
            .into_rgba8();

        assert_eq!(image.get_pixel(0, 0).0, [0, 0, 0, 0]);
        assert_eq!(image.get_pixel(39, 39).0, [0, 0, 0, 0]);
        assert_eq!(image.get_pixel(20, 20).0, [255, 255, 255, 255]);

        let has_antialiased_edge = (0..10).any(|y| {
            (0..10).any(|x| {
                let alpha = image.get_pixel(x, y)[3];
                alpha > 0 && alpha < 255
            })
        });
        assert!(
            has_antialiased_edge,
            "expected smooth sub-pixel anti-aliasing along the rounded corner arc"
        );
    }

    #[test]
    fn wraps_border_along_rounded_corners_without_double_blending_square_corners() {
        let rounded_src = attachment("source:0", png([255, 255, 255, 255], 40, 40));
        let rounded = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 40.0, "height": 40.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": rounded_src.data.len() }]
                }],
                "effects": { "border": true, "cornerRadius": 10.0 }
            }),
            vec![rounded_src],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let rounded_img = image::load_from_memory(&rounded.png_bytes)
            .unwrap()
            .into_rgba8();

        // Diagonal pixel just inside the rounded arc (center at (10, 10), radius 10: (3, 3) is at r≈9.19)
        // must carry the border stroke rather than pure white or transparent.
        let arc_pixel = rounded_img.get_pixel(3, 3).0;
        assert_eq!(arc_pixel[3], 255);
        assert!(
            arc_pixel[0] < 220,
            "expected rounded border to wrap along corner arc, got {arc_pixel:?}"
        );

        // Square border/shadow must blend corner (0, 0) identically to edge (10, 0) (no double-blend).
        let square_src = attachment("source:0", png([200, 200, 200, 255], 32, 32));
        let square = compose_region(
            json!({
                "generation": "generation:test",
                "rect": { "x": 0.0, "y": 0.0, "width": 32.0, "height": 32.0 },
                "sources": [{
                    "globalRect": { "x": 0.0, "y": 0.0, "width": 32.0, "height": 32.0 },
                    "imageParts": [{ "attachmentId": "source:0", "offset": 0, "byteLength": square_src.data.len() }]
                }],
                "effects": { "border": true, "shadow": true }
            }),
            vec![square_src],
            ScreenshotLimits::default(),
        )
        .unwrap();
        let square_img = image::load_from_memory(&square.png_bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(square_img.get_pixel(0, 0).0, square_img.get_pixel(16, 0).0);
        assert_eq!(square_img.get_pixel(16, 16).0, [200, 200, 200, 255]);
    }
}
