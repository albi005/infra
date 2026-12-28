#!/usr/bin/env python3
"""imgopt — fast clipboard/file image cropper, resizer & WebP optimizer."""

from __future__ import annotations

import argparse
import io
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Optional, Tuple

from PIL import Image

IMAGE_MIMES = ("image/png", "image/webp", "image/jpeg", "image/bmp", "image/tiff")


def fmt_size(n: int) -> str:
    if n < 1024:
        return f"{n} B"
    kb = n / 1024.0
    return f"{kb:.1f} KB" if kb < 1024 else f"{kb / 1024.0:.2f} MB"


def fmt_savings(orig: int, out: int) -> str:
    pct = (1.0 - out / orig) * 100.0 if orig else 0.0
    return f"{'-' if pct >= 0 else '+'}{abs(pct):.1f}%"


def notify(summary: str, body: str = "", quiet: bool = False) -> None:
    if quiet or not shutil.which("notify-send"):
        return
    try:
        subprocess.run(
            ["notify-send", "-a", "imgopt", "-h", "string:x-canonical-private-synchronous:imgopt", summary, body],
            check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except OSError:
        pass


def read_clipboard() -> bytes:
    if not shutil.which("wl-paste"):
        raise RuntimeError("wl-paste not found in PATH")
    types = subprocess.run(["wl-paste", "--list-types"], capture_output=True, text=True, check=False)
    if types.returncode != 0:
        raise RuntimeError("Clipboard is empty or Wayland display is unavailable")
    offered = {line.strip() for line in types.stdout.splitlines() if line.strip()}
    mime = next((m for m in IMAGE_MIMES if m in offered), None) or next((m for m in offered if m.startswith("image/")), None)
    if not mime:
        raise LookupError("No image found in clipboard")
    proc = subprocess.run(["wl-paste", "--no-newline", "--type", mime], capture_output=True, check=False)
    if proc.returncode != 0 or not proc.stdout:
        raise LookupError("Failed to read image from clipboard")
    return proc.stdout


def write_clipboard(data: bytes) -> None:
    if not shutil.which("wl-copy"):
        raise RuntimeError("wl-copy not found in PATH")
    proc = subprocess.run(
        ["wl-copy", "--type", "image/webp"],
        input=data, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError("wl-copy failed")


def capture_region() -> bytes:
    if not shutil.which("slurp") or not shutil.which("grim"):
        raise RuntimeError("grim and slurp are required for --capture")
    slurp = subprocess.run(["slurp"], capture_output=True, text=True, check=False)
    if slurp.returncode != 0 or not slurp.stdout.strip():
        raise LookupError("Region capture cancelled")
    grim = subprocess.run(["grim", "-g", slurp.stdout.strip(), "-"], capture_output=True, check=False)
    if grim.returncode != 0 or not grim.stdout:
        raise RuntimeError("grim capture failed")
    return grim.stdout


def parse_crop(spec: str) -> Tuple[int, int, int, int]:
    parts = [int(p.strip()) for p in spec.split(",")]
    if len(parts) != 4 or parts[0] < 0 or parts[1] < 0 or parts[2] <= 0 or parts[3] <= 0:
        raise ValueError("Crop must be X,Y,W,H with X,Y >= 0 and W,H > 0")
    return (parts[0], parts[1], parts[2], parts[3])


def transform(
    img: Image.Image,
    crop: Optional[Tuple[int, int, int, int]] = None,
    max_dim: Optional[int] = None,
) -> Image.Image:
    out = img
    if crop is not None:
        x, y, w, h = crop
        x0, y0 = max(0, min(x, out.width - 1)), max(0, min(y, out.height - 1))
        out = out.crop((x0, y0, max(x0 + 1, min(x + w, out.width)), max(y0 + 1, min(y + h, out.height))))
    if max_dim and max(out.size) > max_dim:
        scale = max_dim / max(out.size)
        out = out.resize((max(1, round(out.width * scale)), max(1, round(out.height * scale))), Image.Resampling.LANCZOS)
    return out


def encode_webp(img: Image.Image, quality: int = 82, lossless: bool = False, fast: bool = False) -> bytes:
    buf = io.BytesIO()
    src = img if img.mode in ("RGB", "RGBA") else img.convert("RGBA")
    src.save(buf, format="WEBP", quality=max(1, min(100, quality)), lossless=lossless, method=2 if fast else 6)
    return buf.getvalue()


def run_gui(raw_bytes: bytes, args: argparse.Namespace) -> int:
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import Gdk, GdkPixbuf, GLib, Gtk

    GLib.set_prgname("imgopt")
    GLib.set_application_name("imgopt")

    src_img = Image.open(io.BytesIO(raw_bytes))
    src_img.load()
    if src_img.mode not in ("RGB", "RGBA"):
        src_img = src_img.convert("RGBA")

    def to_pixbuf(im: Image.Image) -> GdkPixbuf.Pixbuf:
        rgb = im if im.mode in ("RGB", "RGBA") else im.convert("RGBA")
        ch = 4 if rgb.mode == "RGBA" else 3
        return GdkPixbuf.Pixbuf.new_from_bytes(
            GLib.Bytes.new(rgb.tobytes()), GdkPixbuf.Colorspace.RGB, ch == 4, 8,
            rgb.width, rgb.height, rgb.width * ch,
        )

    class Window(Gtk.Window):
        def __init__(self) -> None:
            super().__init__(title="imgopt")
            self.set_default_size(980, 720)
            self.set_position(Gtk.WindowPosition.CENTER)

            self.orig_bytes = len(raw_bytes)
            self.crop_box = parse_crop(args.crop) if args.crop else None
            self.max_dim = args.max_dim or 0
            self.quality = max(1, min(100, args.quality))
            self.lossless = bool(args.lossless)
            self.zoom_1to1 = False
            self.show_original = False
            self.exit_code = 0

            self.preview_pb: Optional[GdkPixbuf.Pixbuf] = None
            self.orig_pb: Optional[GdkPixbuf.Pixbuf] = None
            self.encoded = b""
            self.out_size = src_img.size
            self._debounce_id: Optional[int] = None
            self._dragging = False
            self._drag_start = self._drag_end = (0.0, 0.0)
            self._draw_rect = (0.0, 0.0, 1.0, 1.0)

            self._build_ui()
            self.connect("destroy", Gtk.main_quit)
            self.connect("key-press-event", self._on_key)
            self._update_preview()

        def _build_ui(self) -> None:
            root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8, margin=10)
            self.add(root)

            # Top status + view toggles
            top = Gtk.Box(spacing=8)
            self.stats = Gtk.Label(xalign=0.0)
            top.pack_start(self.stats, True, True, 0)

            self.zoom_btn = Gtk.ToggleButton(label="1:1 Zoom (1)", tooltip_text="Inspect exact pixels")
            self.zoom_btn.connect("toggled", lambda b: (setattr(self, "zoom_1to1", b.get_active()), self._sync_canvas(), self.canvas.queue_draw()))
            top.pack_start(self.zoom_btn, False, False, 0)

            self.orig_btn = Gtk.ToggleButton(label="Original (O)", tooltip_text="Compare original vs WebP")
            self.orig_btn.connect("toggled", lambda b: (setattr(self, "show_original", b.get_active()), self._refresh_stats(), self.canvas.queue_draw()))
            top.pack_start(self.orig_btn, False, False, 0)

            self.reset_btn = Gtk.Button(label="Reset Crop (R)", sensitive=self.crop_box is not None)
            self.reset_btn.connect("clicked", lambda *_: self._reset_crop())
            top.pack_start(self.reset_btn, False, False, 0)
            root.pack_start(top, False, False, 0)

            # Scrollable preview canvas
            scroller = Gtk.ScrolledWindow(hexpand=True, vexpand=True)
            scroller.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
            self.canvas = Gtk.DrawingArea()
            self.canvas.add_events(
                Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK | Gdk.EventMask.POINTER_MOTION_MASK
            )
            self.canvas.connect("draw", self._on_draw)
            self.canvas.connect("button-press-event", self._on_press)
            self.canvas.connect("motion-notify-event", self._on_motion)
            self.canvas.connect("button-release-event", self._on_release)
            scroller.add(self.canvas)
            root.pack_start(scroller, True, True, 0)

            # Bottom controls
            controls = Gtk.Box(spacing=12)
            res = Gtk.Box(spacing=4)
            res.pack_start(Gtk.Label(label="Max px:"), False, False, 0)
            self.max_spin = Gtk.SpinButton.new_with_range(0, 8192, 64)
            self.max_spin.set_value(self.max_dim)
            self.max_spin.connect("value-changed", lambda s: (setattr(self, "max_dim", int(s.get_value())), self._schedule()))
            res.pack_start(self.max_spin, False, False, 0)
            for lbl, val in (("Orig", 0), ("1920", 1920), ("1280", 1280), ("800", 800)):
                btn = Gtk.Button(label=lbl)
                btn.connect("clicked", lambda _, v=val: self.max_spin.set_value(v))
                res.pack_start(btn, False, False, 0)
            controls.pack_start(res, False, False, 0)

            qbox = Gtk.Box(spacing=6)
            qbox.pack_start(Gtk.Label(label="Quality:"), False, False, 0)
            self.q_scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 1, 100, 1)
            self.q_scale.set_value(self.quality)
            self.q_scale.set_draw_value(False)
            self.q_scale.set_size_request(160, -1)
            self.q_scale.set_sensitive(not self.lossless)
            self.q_scale.connect("value-changed", self._on_quality)
            qbox.pack_start(self.q_scale, True, True, 0)

            self.q_lbl = Gtk.Label(label=f"{self.quality:3d}", width_chars=3)
            qbox.pack_start(self.q_lbl, False, False, 0)

            chk = Gtk.CheckButton(label="Lossless", active=self.lossless)
            chk.connect("toggled", self._on_lossless)
            qbox.pack_start(chk, False, False, 0)
            controls.pack_start(qbox, True, True, 0)

            actions = Gtk.Box(spacing=6)
            for lbl, cb, suggested in (
                ("Cancel", lambda *_: self._cancel(), False),
                ("Save + Copy", lambda *_: self._finish(save=True), False),
                ("Copy WebP", lambda *_: self._finish(save=False), True),
            ):
                btn = Gtk.Button(label=lbl)
                if suggested:
                    btn.get_style_context().add_class("suggested-action")
                btn.connect("clicked", cb)
                actions.pack_start(btn, False, False, 0)
            controls.pack_end(actions, False, False, 0)
            root.pack_start(controls, False, False, 0)

            hint = Gtk.Label(
                label="Drag to crop • Double-click/R: reset • 1: 1:1 zoom • O: Original • Enter: Copy • Ctrl+S: Save • Esc: Cancel",
                xalign=0.0,
            )
            hint.set_opacity(0.65)
            root.pack_start(hint, False, False, 0)

        def _schedule(self) -> None:
            if self._debounce_id is not None:
                GLib.source_remove(self._debounce_id)
            self._debounce_id = GLib.timeout_add(45, self._run_debounced)

        def _run_debounced(self) -> bool:
            self._debounce_id = None
            self._update_preview()
            return False

        def _on_quality(self, scale: Gtk.Scale) -> None:
            self.quality = int(round(scale.get_value()))
            self.q_lbl.set_text(f"{self.quality:3d}")
            self._schedule()

        def _on_lossless(self, chk: Gtk.CheckButton) -> None:
            self.lossless = chk.get_active()
            self.q_scale.set_sensitive(not self.lossless)
            self._schedule()

        def _reset_crop(self) -> None:
            if self.crop_box is not None:
                self.crop_box = None
                self._update_preview()

        def _refresh_stats(self) -> None:
            tag = "ORIGINAL" if self.show_original else ("WEBP lossless" if self.lossless else f"WEBP Q{self.quality}")
            crop = " [cropped]" if self.crop_box else ""
            self.stats.set_markup(
                f"<b>{src_img.width}×{src_img.height}</b> → <b>{self.out_size[0]}×{self.out_size[1]}</b>{crop}  •  "
                f"{fmt_size(self.orig_bytes)} → <b>{fmt_size(len(self.encoded))}</b> "
                f"({fmt_savings(self.orig_bytes, len(self.encoded))})  •  <tt>{tag}</tt>"
            )

        def _sync_canvas(self) -> None:
            if self.preview_pb:
                self.canvas.set_size_request(
                    self.preview_pb.get_width() if self.zoom_1to1 else 320,
                    self.preview_pb.get_height() if self.zoom_1to1 else 240,
                )

        def _update_preview(self) -> None:
            im = transform(src_img, self.crop_box, self.max_dim or None)
            self.encoded = encode_webp(im, self.quality, self.lossless, fast=True)
            self.out_size = im.size
            self.orig_pb = to_pixbuf(im)
            with Image.open(io.BytesIO(self.encoded)) as decoded:
                decoded.load()
                self.preview_pb = to_pixbuf(decoded)
            self._refresh_stats()
            self.reset_btn.set_sensitive(self.crop_box is not None)
            self._sync_canvas()
            self.canvas.queue_draw()

        def _on_draw(self, widget: Gtk.DrawingArea, cr) -> bool:
            alloc = widget.get_allocation()
            w, h = alloc.width, alloc.height
            cr.set_source_rgb(0.094, 0.094, 0.145)
            cr.rectangle(0, 0, w, h)
            cr.fill()

            pb = self.orig_pb if self.show_original else self.preview_pb
            if pb is None:
                return False
            iw, ih = pb.get_width(), pb.get_height()
            scale = 1.0 if self.zoom_1to1 else min(w / iw, h / ih, 1.0)
            dw, dh = iw * scale, ih * scale
            ox, oy = (w - dw) / 2.0, (h - dh) / 2.0
            self._draw_rect = (ox, oy, dw, dh)

            cr.save()
            cr.translate(ox, oy)
            cr.scale(scale, scale)
            Gdk.cairo_set_source_pixbuf(cr, pb, 0, 0)
            cr.paint()
            cr.restore()

            if self._dragging:
                x0 = max(ox, min(self._drag_start[0], self._drag_end[0]))
                y0 = max(oy, min(self._drag_start[1], self._drag_end[1]))
                x1 = min(ox + dw, max(self._drag_start[0], self._drag_end[0]))
                y1 = min(oy + dh, max(self._drag_start[1], self._drag_end[1]))
                sw, sh = x1 - x0, y1 - y0
                if sw > 2 and sh > 2:
                    cr.set_source_rgba(0, 0, 0, 0.55)
                    for r in ((ox, oy, dw, y0 - oy), (ox, y1, dw, oy + dh - y1), (ox, y0, x0 - ox, sh), (x1, y0, ox + dw - x1, sh)):
                        cr.rectangle(*r)
                    cr.fill()
                    cr.set_source_rgb(0.537, 0.706, 0.980)
                    cr.set_line_width(2.0)
                    cr.rectangle(x0, y0, sw, sh)
                    cr.stroke()
                    lbl = f"{max(1, round(sw / scale))}×{max(1, round(sh / scale))}"
                    cr.select_font_face("monospace", 0, 1)
                    cr.set_font_size(12)
                    ext = cr.text_extents(lbl)
                    bx, by = x0 + 6, max(oy + 4, y0 + 6)
                    cr.set_source_rgba(0.118, 0.118, 0.180, 0.85)
                    cr.rectangle(bx - 4, by - 2, ext.width + 8, ext.height + 6)
                    cr.fill()
                    cr.set_source_rgb(0.804, 0.839, 0.957)
                    cr.move_to(bx, by + ext.height)
                    cr.show_text(lbl)
            return False

        def _on_press(self, _w: Gtk.Widget, ev: Gdk.EventButton) -> bool:
            if ev.button == 1:
                if ev.type == Gdk.EventType._2BUTTON_PRESS:
                    self._dragging = False
                    self._reset_crop()
                else:
                    self._dragging = True
                    self._drag_start = self._drag_end = (ev.x, ev.y)
                    self.canvas.queue_draw()
            return True

        def _on_motion(self, _w: Gtk.Widget, ev: Gdk.EventMotion) -> bool:
            if self._dragging:
                self._drag_end = (ev.x, ev.y)
                self.canvas.queue_draw()
            return True

        def _on_release(self, _w: Gtk.Widget, ev: Gdk.EventButton) -> bool:
            if ev.button == 1 and self._dragging:
                self._dragging = False
                ox, oy, dw, dh = self._draw_rect
                x0, y0 = max(ox, min(self._drag_start[0], ev.x)), max(oy, min(self._drag_start[1], ev.y))
                x1, y1 = min(ox + dw, max(self._drag_start[0], ev.x)), min(oy + dh, max(self._drag_start[1], ev.y))
                if dw > 0 and dh > 0 and (x1 - x0) >= 8 and (y1 - y0) >= 8:
                    bx, by, bw, bh = self.crop_box or (0, 0, src_img.width, src_img.height)
                    self.crop_box = (
                        bx + round(((x0 - ox) / dw) * bw),
                        by + round(((y0 - oy) / dh) * bh),
                        max(1, round(((x1 - x0) / dw) * bw)),
                        max(1, round(((y1 - y0) / dh) * bh)),
                    )
                    self._update_preview()
                else:
                    self.canvas.queue_draw()
            return True

        def _on_key(self, _w: Gtk.Widget, ev: Gdk.EventKey) -> bool:
            ctrl = bool(ev.state & Gdk.ModifierType.CONTROL_MASK)
            key = Gdk.keyval_name(ev.keyval) or ""
            if key == "Escape":
                self._cancel()
            elif key in ("Return", "KP_Enter") or (ctrl and key.lower() == "c"):
                self._finish(save=False)
            elif ctrl and key.lower() == "s":
                self._finish(save=True)
            elif not isinstance(self.get_focus(), Gtk.SpinButton) and key.lower() in ("1", "o", "r"):
                if key == "1":
                    self.zoom_btn.set_active(not self.zoom_btn.get_active())
                elif key.lower() == "o":
                    self.orig_btn.set_active(not self.orig_btn.get_active())
                else:
                    self._reset_crop()
            else:
                return False
            return True

        def _cancel(self) -> None:
            self.exit_code = 1
            self.destroy()

        def _finish(self, save: bool = False) -> None:
            self.max_spin.update()
            self.max_dim = int(self.max_spin.get_value())
            im = transform(src_img, self.crop_box, self.max_dim or None)
            data = encode_webp(im, self.quality, self.lossless, fast=False)
            saved: Optional[Path] = None
            if save:
                base = Path(os.environ.get("XDG_SCREENSHOTS_DIR", str(Path.home() / "Pictures" / "Screenshots")))
                saved = Path(args.output) if args.output else base / f"opt-{time.strftime('%Y%m%d-%H%M%S')}.webp"
                saved.parent.mkdir(parents=True, exist_ok=True)
                saved.write_bytes(data)
            if not args.no_copy:
                write_clipboard(data)
            body = f"{im.width}×{im.height}  •  {fmt_size(self.orig_bytes)} → {fmt_size(len(data))} ({fmt_savings(self.orig_bytes, len(data))})"
            if saved:
                body += f"\nSaved: {saved}"
            notify("Copied WebP to clipboard" if not args.no_copy else "Saved WebP", body, quiet=args.quiet)
            self.destroy()

    win = Window()
    win.show_all()
    Gtk.main()
    return win.exit_code


def main(argv: Optional[list[str]] = None) -> int:
    p = argparse.ArgumentParser(prog="imgopt", description="Clipboard/file image cropper, resizer & WebP optimizer.")
    p.add_argument("input_pos", nargs="?", help="Input image path (omit for clipboard)")
    p.add_argument("-i", "--input", dest="input_opt", help="Input path ('-' for stdin)")
    p.add_argument("-o", "--output", help="Output path ('-' for stdout; implies --headless)")
    p.add_argument("--capture", action="store_true", help="Capture screen region via grim+slurp")
    p.add_argument("--headless", action="store_true", help="Run without GUI")
    p.add_argument("-q", "--quality", type=int, default=82, help="WebP quality 1-100 (default: 82)")
    p.add_argument("--lossless", action="store_true", help="Lossless WebP")
    p.add_argument("--max-dim", type=int, default=None, help="Max width/height in pixels")
    p.add_argument("--crop", type=str, default=None, help="Crop box X,Y,W,H")
    p.add_argument("--no-copy", action="store_true", help="Skip copying to clipboard")
    p.add_argument("--json", action="store_true", help="Print JSON stats")
    p.add_argument("--quiet", action="store_true", help="Suppress output & notifications")
    args = p.parse_args(argv)

    if not 1 <= args.quality <= 100:
        print("imgopt: --quality must be between 1 and 100", file=sys.stderr)
        return 1

    try:
        src = args.input_opt or args.input_pos
        raw = capture_region() if args.capture else sys.stdin.buffer.read() if src == "-" else Path(src).read_bytes() if src else read_clipboard()
    except LookupError as exc:
        notify("imgopt", str(exc), quiet=args.quiet)
        if not args.quiet:
            print(f"imgopt: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:
        notify("imgopt error", str(exc), quiet=args.quiet)
        if not args.quiet:
            print(f"imgopt: {exc}", file=sys.stderr)
        return 1

    headless = bool(args.headless or args.output is not None or args.json or not (os.environ.get("WAYLAND_DISPLAY") or os.environ.get("DISPLAY")))
    if not headless:
        return run_gui(raw, args)

    try:
        with Image.open(io.BytesIO(raw)) as src_im:
            src_im.load()
            orig_size = src_im.size
            out_im = transform(src_im, parse_crop(args.crop) if args.crop else None, args.max_dim)
            data = encode_webp(out_im, args.quality, args.lossless, fast=False)
            out_size = out_im.size
    except Exception as exc:
        if not args.quiet:
            print(f"imgopt: {exc}", file=sys.stderr)
        return 1

    if args.output == "-":
        sys.stdout.buffer.write(data)
    elif args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(data)
    elif not args.no_copy:
        write_clipboard(data)
        notify(
            "Copied WebP to clipboard",
            f"{out_size[0]}×{out_size[1]}  •  {fmt_size(len(raw))} → {fmt_size(len(data))} ({fmt_savings(len(raw), len(data))})",
            quiet=args.quiet,
        )

    if args.json:
        print(json.dumps({
            "format": "webp", "quality": args.quality, "lossless": args.lossless,
            "orig_bytes": len(raw), "out_bytes": len(data),
            "savings_pct": round((1.0 - len(data) / len(raw)) * 100.0, 2) if raw else 0.0,
            "orig_size": list(orig_size), "out_size": list(out_size),
        }))
    elif not args.quiet and args.output != "-":
        print(f"{orig_size[0]}x{orig_size[1]} -> {out_size[0]}x{out_size[1]} | {fmt_size(len(raw))} -> {fmt_size(len(data))} ({fmt_savings(len(raw), len(data))})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
