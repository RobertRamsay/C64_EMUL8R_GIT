// Where the window opens: fitted to the display on a first run, as it was left after that.
// The same rules as src/main/windowFit.ts. Everything is in physical pixels.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect { pub x: i32, pub y: i32, pub w: i32, pub h: i32 }

#[derive(Clone, Copy, Debug)]
pub struct Area { pub rect: Rect, pub scale: f64 }

const FIRST: (f64, f64) = (1400.0, 900.0);
const MIN: (f64, f64) = (800.0, 600.0);

fn px(v: f64, scale: f64) -> i32 { (v * scale).round() as i32 }

/// The smallest size allowed: 800x600, or the whole work area of a display with less room.
pub fn min_size(a: &Area) -> (i32, i32) { (px(MIN.0, a.scale).min(a.rect.w), px(MIN.1, a.scale).min(a.rect.h)) }

/// The first of `areas` (main display first) is used unless `saved` is mostly on another.
/// Returns the window's outer rectangle and the display it is on.
pub fn fit(areas: &[Area], saved: Option<Rect>) -> Option<(Rect, Area)> {
    let mut area = *areas.first()?;
    let mut most = 0i64;
    if let Some(s) = saved {
        for a in areas {
            let r = a.rect;
            let w = (s.x + s.w).min(r.x + r.w) - s.x.max(r.x);
            let h = (s.y + s.h).min(r.y + r.h) - s.y.max(r.y);
            if w > 0 && h > 0 && w as i64 * h as i64 > most { most = w as i64 * h as i64; area = *a; }
        }
    }
    let (r, min) = (area.rect, min_size(&area));
    let (want_w, want_h) = saved.map_or((px(FIRST.0, area.scale), px(FIRST.1, area.scale)), |s| (s.w, s.h));
    let (w, h) = (want_w.min(r.w).max(min.0), want_h.min(r.h).max(min.1));
    let (x, y) = match saved {
        Some(s) if most > 0 => (s.x.min(r.x + r.w - w).max(r.x), s.y.min(r.y + r.h - h).max(r.y)),
        // its display is gone, or a first run: in the middle
        _ => (r.x + (r.w - w) / 2, r.y + (r.h - h) / 2),
    };
    Some((Rect { x, y, w, h }, area))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn area(x: i32, y: i32, w: i32, h: i32, scale: f64) -> Area { Area { rect: Rect { x, y, w, h }, scale } }
    fn inside(r: Rect, a: Rect) -> bool { r.x >= a.x && r.y >= a.y && r.x + r.w <= a.x + a.w && r.y + r.h <= a.y + a.h }

    #[test]
    fn first_run_fits() {
        // 1600x900 at 125%, 1366x768 at 100%, 1366x768 at 150% (less than 800x600), a taskbar on the left
        for a in [area(0, 0, 1600, 850, 1.25), area(0, 0, 1366, 728, 1.0), area(0, 0, 1366, 708, 1.5), area(60, 0, 1540, 900, 1.25)] {
            let (r, _) = fit(&[a], None).unwrap();
            assert!(inside(r, a.rect), "{r:?} in {a:?}");
        }
        assert_eq!(fit(&[area(0, 0, 2560, 1400, 1.0)], None).unwrap().0, Rect { x: 580, y: 250, w: 1400, h: 900 });
    }

    #[test]
    fn saved_place() {
        let (a, b) = (area(0, 0, 1920, 1040, 1.0), area(1920, 0, 1600, 850, 1.25));
        let s = Rect { x: 2000, y: 40, w: 1100, h: 780 };
        assert_eq!(fit(&[a, b], Some(s)).unwrap().0, s);
        // that display is gone
        assert_eq!(fit(&[a], Some(s)).unwrap().0, Rect { x: 410, y: 130, w: 1100, h: 780 });
        // left partly off the screen, and bigger than it
        assert_eq!(fit(&[a], Some(Rect { x: -300, y: 900, w: 1000, h: 700 })).unwrap().0, Rect { x: 0, y: 340, w: 1000, h: 700 });
        assert_eq!(fit(&[a], Some(Rect { x: 0, y: 0, w: 3000, h: 2000 })).unwrap().0, a.rect);
    }
}
