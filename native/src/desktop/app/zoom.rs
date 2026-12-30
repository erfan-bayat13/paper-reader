use super::*;

pub(super) const PAGE_GAP: f32 = 16.0;

#[derive(Default)]
pub(super) struct View {
    offset: Vec2,
    width: f32,
}

impl View {
    // Scale page contents, leaving the gaps between sheets at a fixed size.
    fn anchored(&self, anchor: Vec2, new_width: f32, heights: impl Iterator<Item = f32>) -> Vec2 {
        let scale = new_width / self.width;
        let pos = self.offset + anchor;
        let mut y = pos.y;
        let mut fixed = 0.0;
        for height in heights {
            if y <= height {
                break;
            }
            y -= height;
            fixed += y.min(PAGE_GAP);
            if y <= PAGE_GAP {
                break;
            }
            y -= PAGE_GAP;
        }
        let x = pos.x * scale;
        Vec2::new(x, (pos.y - fixed) * scale + fixed) - anchor
    }

    pub(super) fn record(&mut self, width: f32, offset: Vec2) {
        self.width = width;
        self.offset = offset;
    }
}

impl ReaderApp {
    pub(super) fn zoom_input(&mut self, ui: &egui::Ui, viewport: egui::Rect) -> (f32, Option<Vec2>) {
        let mut anchor = viewport.size() * 0.5;
        ui.input(|input| {
            if let Some(pointer) = input.pointer.hover_pos().filter(|p| viewport.contains(*p)) {
                let delta = input.zoom_delta();
                if delta != 1.0 && delta.is_finite() {
                    self.zoom *= delta;
                    anchor = pointer - viewport.min;
                }
            }
            if input.modifiers.command || input.modifiers.ctrl {
                use egui::Key;
                if input.key_pressed(Key::Plus) || input.key_pressed(Key::Equals) {
                    self.zoom += 0.1;
                }
                if input.key_pressed(Key::Minus) {
                    self.zoom -= 0.1;
                }
                if input.key_pressed(Key::Num0) {
                    self.zoom = 1.0;
                }
            }
        });
        self.zoom = self.zoom.clamp(0.5, 4.0);
        let width = viewport.width().max(1.0) * self.zoom;
        let offset = self.paper.as_ref().and_then(|paper| {
            if self.view.width <= 0.0 || self.view.width == width {
                return None;
            }
            let heights = paper
                .pages
                .iter()
                .map(|page| self.view.width * page.height / page.width);
            Some(self.view.anchored(anchor, width, heights).max(Vec2::ZERO))
        });
        (width, offset)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zoom_preserves_the_point_on_a_later_page() {
        let view = View {
            width: 400.,
            offset: Vec2::new(0., 1050.),
        };
        let anchor = Vec2::new(70., 120.);
        let after = view.anchored(anchor, 800., [600., 400., 600.].into_iter());
        assert_eq!(after, Vec2::new(70., 2188.));
        let next = View {
            width: 800.,
            offset: after,
        };
        assert_eq!(
            next.anchored(anchor, 400., [1200., 800., 1200.].into_iter()),
            view.offset
        );
    }
}
