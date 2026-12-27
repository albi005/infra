#!/usr/bin/env python3
"""imgopt — fast clipboard/file image cropper, resizer & WebP optimizer.

Interactive mode (default when a display is available and --headless/-o is not set):
  - Loads image from Wayland clipboard (or file / --capture)
  - Click-and-drag on the preview to crop
  - Adjust max resolution & WebP quality with live decoded WebP preview
  - Toggle 1:1 zoom (key `1`) and Original vs WebP (key `o`) to inspect text readability
  - Press Enter / Ctrl+C to copy optimized WebP to clipboard, Ctrl+S to also save

Headless / CLI mode:
  imgopt --headless -i in.png -o out.webp -q 80 --max-dim 1280
  imgopt --headless -i in.png -o out.webp --crop 10,20,800,400 --json
  imgopt --headless -q 75 --max-dim 1600   # optimizes clipboard in place
"""

from __future__ import annotations

import argparse
import io
import json
import os
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Tuple

from PIL import Image

IMAGE_MIME_PREFERENCE = (
    "image/png",
    "image/webp",
    "image/jpeg",
    "image/bmp",
    "image/tiff",
)

FORMAT_MIME = {
    "webp": "image/webp",
    "png": "image/png",
    "jpeg": "image/jpeg",
}


@dataclass
class OptimizeResult:
    data: bytes
    orig_bytes: int
    orig_size: Tuple[int, int]
    out_size: Tuple[int, int]
    fmt: str
    quality: int
    lossless: bool

    @property
    def savings_pct(self) -> float:
        if self.orig_bytes <= 0:
            return 0.0
        return (1.0 - (len(self.data) / self.orig_bytes)) * 100.0


def fmt_size(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    kb = num_bytes / 1024.0
    if kb < 1024:
        return f"{kb:.1f} KB"
    return f"{kb / 1024.0:.2f} MB"


def notify(summary: str, body: str = "", quiet: bool = False) -> None:
    if quiet or not shutil.which("notify-send"):
        return
    try:
        subprocess.run(
            [
                "notify-send",
                "-a",
                "imgopt",
                "-h",
                "string:x-canonical-private-synchronous:imgopt",
                summary,
                body,
            ],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError:
        pass


def read_clipboard_image() -> bytes:
    if not shutil.which("wl-paste"):
        raise RuntimeError("wl-paste not found in PATH")
    types_proc = subprocess.run(
        ["wl-paste", "--list-types"],
        capture_output=True,
        text=True,
        check=False,
    )
    if types_proc.returncode != 0:
        raise RuntimeError("Clipboard is empty or Wayland display is unavailable")
    offered = {line.strip() for line in types_proc.stdout.splitlines() if line.strip()}
    chosen = next((m for m in IMAGE_MIME_PREFERENCE if m in offered), None)
    if not chosen:
        chosen = next((m for m in offered if m.startswith("image/")), None)
    if not chosen:
        raise LookupError("No image found in clipboard")
    proc = subprocess.run(
        ["wl-paste", "--no-newline", "--type", chosen],
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise LookupError("Failed to read image from clipboard")
    return proc.stdout


def write_clipboard_image(data: bytes, mime: str = "image/webp") -> None:
    if not shutil.which("wl-copy"):
        raise RuntimeError("wl-copy not found in PATH")
    proc = subprocess.run(
        ["wl-copy", "--type", mime],
        input=data,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError("wl-copy failed")


def format_savings(orig_bytes: int, out_bytes: int) -> str:
    savings = (1.0 - (out_bytes / orig_bytes)) * 100.0 if orig_bytes else 0.0
    sign = "-" if savings >= 0 else "+"
    return f"{sign}{abs(savings):.1f}%"


def format_notify_summary(out_size: Tuple[int, int], orig_bytes: int, out_bytes: int) -> str:
    return (
        f"{out_size[0]}×{out_size[1]}  •  "
        f"{fmt_size(orig_bytes)} → {fmt_size(out_bytes)} "
        f"({format_savings(orig_bytes, out_bytes)})"
    )


def capture_region_image() -> bytes:
    if not shutil.which("slurp") or not shutil.which("grim"):
        raise RuntimeError("grim and slurp are required for --capture")
    slurp = subprocess.run(["slurp"], capture_output=True, text=True, check=False)
    if slurp.returncode != 0 or not slurp.stdout.strip():
        raise LookupError("Region capture cancelled")
    geom = slurp.stdout.strip()
    grim = subprocess.run(["grim", "-g", geom, "-"], capture_output=True, check=False)
    if grim.returncode != 0 or not grim.stdout:
        raise RuntimeError("grim capture failed")
    return grim.stdout


def parse_crop(spec: str) -> Tuple[int, int, int, int]:
    parts = [p.strip() for p in spec.split(",")]
    if len(parts) != 4:
        raise ValueError("Crop must be X,Y,W,H")
    x, y, w, h = (int(p) for p in parts)
    if w <= 0 or h <= 0 or x < 0 or y < 0:
        raise ValueError("Crop X,Y must be >= 0 and W,H must be > 0")
    return (x, y, w, h)


def transform_image(
    img: Image.Image,
    crop: Optional[Tuple[int, int, int, int]] = None,
    max_width: Optional[int] = None,
    max_height: Optional[int] = None,
    max_dim: Optional[int] = None,
) -> Image.Image:
    out = img
    if crop is not None:
        x, y, w, h = crop
        x0 = max(0, min(x, out.width - 1))
        y0 = max(0, min(y, out.height - 1))
        x1 = max(x0 + 1, min(x + w, out.width))
        y1 = max(y0 + 1, min(y + h, out.height))
        out = out.crop((x0, y0, x1, y1))

    limit_w = max_width or max_dim
    limit_h = max_height or max_dim
    if limit_w or limit_h:
        cur_w, cur_h = out.size
        scale = 1.0
        if limit_w and cur_w > limit_w:
            scale = min(scale, limit_w / cur_w)
        if limit_h and cur_h > limit_h:
            scale = min(scale, limit_h / cur_h)
        if scale < 1.0:
            new_w = max(1, int(round(cur_w * scale)))
            new_h = max(1, int(round(cur_h * scale)))
            out = out.resize((new_w, new_h), Image.Resampling.LANCZOS)
    return out


def encode_image(
    img: Image.Image,
    fmt: str = "webp",
    quality: int = 82,
    lossless: bool = False,
    fast: bool = False,
) -> bytes:
    buf = io.BytesIO()
    fmt = fmt.lower()
    if fmt == "webp":
        save_img = img if img.mode in ("RGB", "RGBA") else img.convert("RGBA")
        save_img.save(
            buf,
            format="WEBP",
            quality=max(1, min(100, quality)),
            lossless=lossless,
            method=2 if fast else 6,
        )
    elif fmt == "png":
        save_img = img if img.mode in ("RGB", "RGBA", "P", "L") else img.convert("RGBA")
        save_img.save(buf, format="PNG", optimize=not fast)
    elif fmt == "jpeg":
        save_img = img.convert("RGB")
        save_img.save(
            buf,
            format="JPEG",
            quality=max(1, min(100, quality)),
            optimize=not fast,
        )
    else:
        raise ValueError(f"Unsupported format: {fmt}")
    return buf.getvalue()


def optimize_bytes(
    raw_bytes: bytes,
    *,
    crop: Optional[Tuple[int, int, int, int]] = None,
    max_width: Optional[int] = None,
    max_height: Optional[int] = None,
    max_dim: Optional[int] = None,
    quality: int = 82,
    lossless: bool = False,
    fmt: str = "webp",
    fast: bool = False,
) -> OptimizeResult:
    with Image.open(io.BytesIO(raw_bytes)) as src:
        src.load()
        orig_size = src.size
        transformed = transform_image(
            src,
            crop=crop,
            max_width=max_width,
            max_height=max_height,
            max_dim=max_dim,
        )
        encoded = encode_image(
            transformed,
            fmt=fmt,
            quality=quality,
            lossless=lossless,
            fast=fast,
        )
        return OptimizeResult(
            data=encoded,
            orig_bytes=len(raw_bytes),
            orig_size=orig_size,
            out_size=transformed.size,
            fmt=fmt,
            quality=quality,
            lossless=lossless,
        )


def default_save_path(fmt: str) -> Path:
    base = Path(
        os.environ.get("XDG_SCREENSHOTS_DIR", str(Path.home() / "Pictures" / "Screenshots"))
    )
    base.mkdir(parents=True, exist_ok=True)
    ts = time.strftime("%Y%m%d-%H%M%S")
    return base / f"opt-{ts}.{fmt}"


def run_gui(raw_bytes: bytes, args: argparse.Namespace) -> int:
    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import Gdk, GdkPixbuf, GLib, Gtk

    # Ensure Wayland xdg_toplevel app_id is "imgopt" even when wrapped by Nix.
    GLib.set_prgname("imgopt")
    GLib.set_application_name("imgopt")

    src_img = Image.open(io.BytesIO(raw_bytes))
    src_img.load()
    if src_img.mode not in ("RGB", "RGBA"):
        src_img = src_img.convert("RGBA")

    def pil_to_pixbuf(im: Image.Image) -> GdkPixbuf.Pixbuf:
        rgb = im if im.mode in ("RGB", "RGBA") else im.convert("RGBA")
        has_alpha = rgb.mode == "RGBA"
        channels = 4 if has_alpha else 3
        raw = rgb.tobytes()
        gbytes = GLib.Bytes.new(raw)
        return GdkPixbuf.Pixbuf.new_from_bytes(
            gbytes,
            GdkPixbuf.Colorspace.RGB,
            has_alpha,
            8,
            rgb.width,
            rgb.height,
            rgb.width * channels,
        )

    class ImgOptWindow(Gtk.Window):
        def __init__(self) -> None:
            super().__init__(title="imgopt")
            self.set_default_size(980, 720)
            self.set_position(Gtk.WindowPosition.CENTER)

            self.orig_bytes = len(raw_bytes)
            self.src_img = src_img
            self.crop_box: Optional[Tuple[int, int, int, int]] = (
                parse_crop(args.crop) if args.crop else None
            )
            self.max_dim: int = args.max_dim or 0
            self.quality: int = max(1, min(100, args.quality))
            self.lossless: bool = bool(args.lossless)
            self.fmt: str = args.format
            self.zoom_1to1: bool = False
            self.show_original: bool = False
            self.exit_code: int = 0

            self.preview_pixbuf: Optional[GdkPixbuf.Pixbuf] = None
            self.orig_pixbuf: Optional[GdkPixbuf.Pixbuf] = None
            self.encoded_bytes: bytes = b""
            self.encoded_size: Tuple[int, int] = src_img.size
            self._debounce_id: Optional[int] = None

            # Drag-to-crop state (in widget coordinates)
            self._dragging = False
            self._drag_start = (0.0, 0.0)
            self._drag_end = (0.0, 0.0)
            self._draw_rect = (0.0, 0.0, 1.0, 1.0)  # x, y, w, h of rendered image

            self._build_ui()
            self.connect("destroy", Gtk.main_quit)
            self.connect("key-press-event", self._on_key_press)
            self._update_preview(fast=True)

        def _build_ui(self) -> None:
            root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
            root.set_margin_top(10)
            root.set_margin_bottom(10)
            root.set_margin_start(10)
            root.set_margin_end(10)
            self.add(root)

            # Top status + view toolbar
            top = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
            self.stats_label = Gtk.Label()
            self.stats_label.set_xalign(0.0)
            self.stats_label.set_selectable(False)
            top.pack_start(self.stats_label, True, True, 0)

            self.zoom_btn = Gtk.ToggleButton(label="1:1 Zoom (1)")
            self.zoom_btn.set_tooltip_text("Inspect exact pixels for text readability")
            self.zoom_btn.connect("toggled", self._on_zoom_toggled)
            top.pack_start(self.zoom_btn, False, False, 0)

            self.orig_btn = Gtk.ToggleButton(label="Original (O)")
            self.orig_btn.set_tooltip_text("Compare uncompressed original vs WebP preview")
            self.orig_btn.connect("toggled", self._on_orig_toggled)
            top.pack_start(self.orig_btn, False, False, 0)

            self.reset_crop_btn = Gtk.Button(label="Reset Crop (R)")
            self.reset_crop_btn.set_sensitive(self.crop_box is not None)
            self.reset_crop_btn.connect("clicked", lambda *_: self._reset_crop())
            top.pack_start(self.reset_crop_btn, False, False, 0)

            root.pack_start(top, False, False, 0)

            # Preview canvas inside scrolled window
            self.scroller = Gtk.ScrolledWindow()
            self.scroller.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
            self.scroller.set_hexpand(True)
            self.scroller.set_vexpand(True)

            self.canvas = Gtk.DrawingArea()
            self.canvas.add_events(
                Gdk.EventMask.BUTTON_PRESS_MASK
                | Gdk.EventMask.BUTTON_RELEASE_MASK
                | Gdk.EventMask.POINTER_MOTION_MASK
            )
            self.canvas.connect("draw", self._on_draw)
            self.canvas.connect("button-press-event", self._on_button_press)
            self.canvas.connect("motion-notify-event", self._on_motion)
            self.canvas.connect("button-release-event", self._on_button_release)
            self.scroller.add(self.canvas)
            root.pack_start(self.scroller, True, True, 0)

            # Controls bar
            controls = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)

            # Resolution presets + custom spin
            res_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
            res_box.pack_start(Gtk.Label(label="Max px:"), False, False, 0)
            self.max_spin = Gtk.SpinButton.new_with_range(0, 8192, 64)
            self.max_spin.set_value(self.max_dim)
            self.max_spin.set_tooltip_text("Max width/height in pixels (0 = original)")
            self.max_spin.connect("value-changed", self._on_max_dim_changed)
            res_box.pack_start(self.max_spin, False, False, 0)

            for label, val in (("Orig", 0), ("1920", 1920), ("1280", 1280), ("800", 800)):
                btn = Gtk.Button(label=label)
                btn.connect("clicked", lambda _, v=val: self.max_spin.set_value(v))
                res_box.pack_start(btn, False, False, 0)
            controls.pack_start(res_box, False, False, 0)

            # Quality slider
            q_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            q_box.pack_start(Gtk.Label(label="Quality:"), False, False, 0)
            self.q_scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 1, 100, 1)
            self.q_scale.set_value(self.quality)
            self.q_scale.set_draw_value(False)
            self.q_scale.set_size_request(160, -1)
            self.q_scale.set_sensitive(not self.lossless)
            self.q_scale.connect("value-changed", self._on_quality_changed)
            q_box.pack_start(self.q_scale, True, True, 0)

            self.q_label = Gtk.Label(label=f"{self.quality:3d}")
            self.q_label.set_width_chars(3)
            q_box.pack_start(self.q_label, False, False, 0)

            self.lossless_chk = Gtk.CheckButton(label="Lossless")
            self.lossless_chk.set_active(self.lossless)
            self.lossless_chk.connect("toggled", self._on_lossless_toggled)
            q_box.pack_start(self.lossless_chk, False, False, 0)
            controls.pack_start(q_box, True, True, 0)

            # Action buttons
            actions = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
            cancel_btn = Gtk.Button(label="Cancel")
            cancel_btn.connect("clicked", lambda *_: self._cancel())
            actions.pack_start(cancel_btn, False, False, 0)

            save_btn = Gtk.Button(label="Save + Copy")
            save_btn.set_tooltip_text("Save to Screenshots folder & copy WebP (Ctrl+S)")
            save_btn.connect("clicked", lambda *_: self._finish(save=True))
            actions.pack_start(save_btn, False, False, 0)

            copy_btn = Gtk.Button(label="Copy WebP")
            copy_btn.get_style_context().add_class("suggested-action")
            copy_btn.set_tooltip_text("Copy optimized WebP to clipboard (Enter)")
            copy_btn.connect("clicked", lambda *_: self._finish(save=False))
            actions.pack_start(copy_btn, False, False, 0)

            controls.pack_end(actions, False, False, 0)
            root.pack_start(controls, False, False, 0)

            hint = Gtk.Label(
                label="Drag preview to crop • Double-click or R to reset • 1: 1:1 zoom • O: Original • Enter: Copy • Esc: Cancel"
            )
            hint.set_opacity(0.65)
            hint.set_xalign(0.0)
            root.pack_start(hint, False, False, 0)

        def _schedule_preview(self) -> None:
            if self._debounce_id is not None:
                GLib.source_remove(self._debounce_id)
            self._debounce_id = GLib.timeout_add(45, self._run_debounced_preview)

        def _run_debounced_preview(self) -> bool:
            self._debounce_id = None
            self._update_preview(fast=True)
            return False

        def _refresh_stats_label(self) -> None:
            out_len = len(self.encoded_bytes)
            mode_tag = (
                "ORIGINAL"
                if self.show_original
                else (
                    f"{self.fmt.upper()} lossless"
                    if self.lossless
                    else f"{self.fmt.upper()} Q{self.quality}"
                )
            )
            crop_tag = " [cropped]" if self.crop_box else ""
            self.stats_label.set_markup(
                f"<b>{self.src_img.width}×{self.src_img.height}</b> → "
                f"<b>{self.encoded_size[0]}×{self.encoded_size[1]}</b>{crop_tag}  •  "
                f"{fmt_size(self.orig_bytes)} → <b>{fmt_size(out_len)}</b> "
                f"({format_savings(self.orig_bytes, out_len)})  •  <tt>{mode_tag}</tt>"
            )

        def _update_preview(self, fast: bool = True) -> None:
            transformed = transform_image(
                self.src_img,
                crop=self.crop_box,
                max_width=args.max_width if not self.max_dim else None,
                max_height=args.max_height if not self.max_dim else None,
                max_dim=self.max_dim or None,
            )
            self.encoded_bytes = encode_image(
                transformed,
                fmt=self.fmt,
                quality=self.quality,
                lossless=self.lossless,
                fast=fast,
            )
            self.encoded_size = transformed.size
            self.orig_pixbuf = pil_to_pixbuf(transformed)
            with Image.open(io.BytesIO(self.encoded_bytes)) as decoded:
                decoded.load()
                self.preview_pixbuf = pil_to_pixbuf(decoded)

            self._refresh_stats_label()
            self.reset_crop_btn.set_sensitive(self.crop_box is not None)
            self._sync_canvas_size()
            self.canvas.queue_draw()

        def _sync_canvas_size(self) -> None:
            pb = self.preview_pixbuf
            if pb is None:
                return
            if self.zoom_1to1:
                self.canvas.set_size_request(pb.get_width(), pb.get_height())
            else:
                self.canvas.set_size_request(320, 240)

        def _on_zoom_toggled(self, btn: Gtk.ToggleButton) -> None:
            self.zoom_1to1 = btn.get_active()
            self._sync_canvas_size()
            self.canvas.queue_draw()

        def _on_orig_toggled(self, btn: Gtk.ToggleButton) -> None:
            self.show_original = btn.get_active()
            self._refresh_stats_label()
            self.canvas.queue_draw()

        def _on_max_dim_changed(self, spin: Gtk.SpinButton) -> None:
            self.max_dim = int(spin.get_value())
            self._schedule_preview()

        def _on_quality_changed(self, scale: Gtk.Scale) -> None:
            self.quality = int(round(scale.get_value()))
            self.q_label.set_text(f"{self.quality:3d}")
            self._schedule_preview()

        def _on_lossless_toggled(self, chk: Gtk.CheckButton) -> None:
            self.lossless = chk.get_active()
            self.q_scale.set_sensitive(not self.lossless)
            self._schedule_preview()

        def _reset_crop(self) -> None:
            if self.crop_box is not None:
                self.crop_box = None
                self._update_preview(fast=True)

        def _on_draw(self, widget: Gtk.DrawingArea, cr) -> bool:
            alloc = widget.get_allocation()
            w, h = alloc.width, alloc.height

            # Catppuccin Mocha crust background
            cr.set_source_rgb(0.094, 0.094, 0.145)
            cr.rectangle(0, 0, w, h)
            cr.fill()

            pb = self.orig_pixbuf if self.show_original else self.preview_pixbuf
            if pb is None:
                return False

            iw, ih = pb.get_width(), pb.get_height()
            if self.zoom_1to1:
                scale = 1.0
            else:
                scale = min(w / iw, h / ih, 1.0)
            dw, dh = iw * scale, ih * scale
            ox, oy = (w - dw) / 2.0, (h - dh) / 2.0
            self._draw_rect = (ox, oy, dw, dh)

            cr.save()
            cr.translate(ox, oy)
            cr.scale(scale, scale)
            Gdk.cairo_set_source_pixbuf(cr, pb, 0, 0)
            cr.paint()
            cr.restore()

            # Draw active crop selection rectangle
            if self._dragging:
                x0 = max(ox, min(self._drag_start[0], self._drag_end[0]))
                y0 = max(oy, min(self._drag_start[1], self._drag_end[1]))
                x1 = min(ox + dw, max(self._drag_start[0], self._drag_end[0]))
                y1 = min(oy + dh, max(self._drag_start[1], self._drag_end[1]))
                sw, sh = x1 - x0, y1 - y0
                if sw > 2 and sh > 2:
                    # Dim exterior
                    cr.set_source_rgba(0.0, 0.0, 0.0, 0.55)
                    cr.rectangle(ox, oy, dw, y0 - oy)
                    cr.rectangle(ox, y1, dw, (oy + dh) - y1)
                    cr.rectangle(ox, y0, x0 - ox, sh)
                    cr.rectangle(x1, y0, (ox + dw) - x1, sh)
                    cr.fill()

                    # Catppuccin Blue crop border
                    cr.set_source_rgb(0.537, 0.706, 0.980)
                    cr.set_line_width(2.0)
                    cr.rectangle(x0, y0, sw, sh)
                    cr.stroke()

                    # Live pixel dimension label
                    px_w = max(1, int(round(sw / scale)))
                    px_h = max(1, int(round(sh / scale)))
                    label = f"{px_w}×{px_h}"
                    cr.select_font_face("monospace", 0, 1)
                    cr.set_font_size(12)
                    ext = cr.text_extents(label)
                    bx, by = x0 + 6, max(oy + 4, y0 + 6)
                    cr.set_source_rgba(0.118, 0.118, 0.180, 0.85)
                    cr.rectangle(bx - 4, by - 2, ext.width + 8, ext.height + 6)
                    cr.fill()
                    cr.set_source_rgb(0.804, 0.839, 0.957)
                    cr.move_to(bx, by + ext.height)
                    cr.show_text(label)

            return False

        def _on_button_press(self, _w: Gtk.Widget, ev: Gdk.EventButton) -> bool:
            if ev.button == 1:
                if ev.type == Gdk.EventType._2BUTTON_PRESS:
                    self._dragging = False
                    self._reset_crop()
                    return True
                self._dragging = True
                self._drag_start = (ev.x, ev.y)
                self._drag_end = (ev.x, ev.y)
                self.canvas.queue_draw()
            return True

        def _on_motion(self, _w: Gtk.Widget, ev: Gdk.EventMotion) -> bool:
            if self._dragging:
                self._drag_end = (ev.x, ev.y)
                self.canvas.queue_draw()
            return True

        def _on_button_release(self, _w: Gtk.Widget, ev: Gdk.EventButton) -> bool:
            if ev.button == 1 and self._dragging:
                self._dragging = False
                ox, oy, dw, dh = self._draw_rect
                if dw <= 0 or dh <= 0:
                    return True
                x0 = max(ox, min(self._drag_start[0], ev.x))
                y0 = max(oy, min(self._drag_start[1], ev.y))
                x1 = min(ox + dw, max(self._drag_start[0], ev.x))
                y1 = min(oy + dh, max(self._drag_start[1], ev.y))
                if (x1 - x0) >= 8 and (y1 - y0) >= 8:
                    # Map selection relative to current crop (in original source coordinates)
                    base_x, base_y, base_w, base_h = (
                        self.crop_box
                        if self.crop_box is not None
                        else (0, 0, self.src_img.width, self.src_img.height)
                    )
                    nx = base_x + int(round(((x0 - ox) / dw) * base_w))
                    ny = base_y + int(round(((y0 - oy) / dh) * base_h))
                    nw = max(1, int(round(((x1 - x0) / dw) * base_w)))
                    nh = max(1, int(round(((y1 - y0) / dh) * base_h)))
                    self.crop_box = (nx, ny, nw, nh)
                    self._update_preview(fast=True)
                else:
                    self.canvas.queue_draw()
            return True

        def _on_key_press(self, _w: Gtk.Widget, ev: Gdk.EventKey) -> bool:
            ctrl = bool(ev.state & Gdk.ModifierType.CONTROL_MASK)
            key = Gdk.keyval_name(ev.keyval) or ""
            if key == "Escape":
                self._cancel()
                return True
            if key in ("Return", "KP_Enter"):
                self._finish(save=False)
                return True
            if ctrl and key.lower() == "c":
                self._finish(save=False)
                return True
            if ctrl and key.lower() == "s":
                self._finish(save=True)
                return True
            if not isinstance(self.get_focus(), Gtk.SpinButton):
                if key == "1":
                    self.zoom_btn.set_active(not self.zoom_btn.get_active())
                    return True
                if key.lower() == "o":
                    self.orig_btn.set_active(not self.orig_btn.get_active())
                    return True
                if key.lower() == "r":
                    self._reset_crop()
                    return True
            return False

        def _cancel(self) -> None:
            self.exit_code = 1
            self.destroy()

        def _finish(self, save: bool = False) -> None:
            # Commit any typed value in the Max px spinbox before encoding
            self.max_spin.update()
            self.max_dim = int(self.max_spin.get_value())

            transformed = transform_image(
                self.src_img,
                crop=self.crop_box,
                max_width=args.max_width if not self.max_dim else None,
                max_height=args.max_height if not self.max_dim else None,
                max_dim=self.max_dim or None,
            )
            out_data = encode_image(
                transformed,
                fmt=self.fmt,
                quality=self.quality,
                lossless=self.lossless,
                fast=False,
            )
            saved_path: Optional[Path] = None
            if save:
                saved_path = Path(args.output) if args.output else default_save_path(self.fmt)
                saved_path.parent.mkdir(parents=True, exist_ok=True)
                saved_path.write_bytes(out_data)
            if not args.no_copy:
                write_clipboard_image(out_data, FORMAT_MIME[self.fmt])

            body = format_notify_summary(transformed.size, self.orig_bytes, len(out_data))
            if saved_path:
                body += f"\nSaved: {saved_path}"
            title = (
                f"Copied {self.fmt.upper()} to clipboard"
                if not args.no_copy
                else (f"Saved {self.fmt.upper()}" if saved_path else f"Optimized {self.fmt.upper()}")
            )
            notify(title, body, quiet=args.quiet)
            self.exit_code = 0
            self.destroy()

    win = ImgOptWindow()
    win.show_all()
    Gtk.main()
    return win.exit_code


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="imgopt",
        description="Fast clipboard/file image cropper, resizer & WebP optimizer.",
    )
    p.add_argument("input_pos", nargs="?", help="Input image path (omit to read clipboard)")
    p.add_argument("-i", "--input", dest="input_opt", help="Input image path ('-' for stdin)")
    p.add_argument("-o", "--output", help="Output path ('-' for stdout; implies --headless)")
    p.add_argument("--capture", action="store_true", help="Capture a screen region via grim+slurp")
    p.add_argument("--headless", action="store_true", help="Run without GUI")
    p.add_argument("-q", "--quality", type=int, default=82, help="Quality 1-100 (default: 82)")
    p.add_argument("--lossless", action="store_true", help="Use lossless WebP compression")
    p.add_argument("--max-dim", type=int, default=None, help="Max width and height in pixels")
    p.add_argument("--max-width", type=int, default=None, help="Max width in pixels")
    p.add_argument("--max-height", type=int, default=None, help="Max height in pixels")
    p.add_argument("--crop", type=str, default=None, help="Crop box X,Y,W,H in source pixels")
    p.add_argument(
        "--format",
        choices=("webp", "png", "jpeg"),
        default="webp",
        help="Output image format (default: webp)",
    )
    p.add_argument("--no-copy", action="store_true", help="Do not copy result to clipboard")
    p.add_argument("--json", action="store_true", help="Print machine-readable JSON stats")
    p.add_argument("--quiet", action="store_true", help="Suppress notifications and status output")
    return p


def load_input_bytes(args: argparse.Namespace) -> bytes:
    src = args.input_opt or args.input_pos
    if args.capture:
        return capture_region_image()
    if src == "-":
        return sys.stdin.buffer.read()
    if src:
        return Path(src).read_bytes()
    return read_clipboard_image()


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if not 1 <= args.quality <= 100:
        print("imgopt: --quality must be between 1 and 100", file=sys.stderr)
        return 1

    try:
        raw_bytes = load_input_bytes(args)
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

    headless = bool(args.headless or args.output is not None or args.json)
    if not headless and not (os.environ.get("WAYLAND_DISPLAY") or os.environ.get("DISPLAY")):
        headless = True

    if not headless:
        return run_gui(raw_bytes, args)

    try:
        crop = parse_crop(args.crop) if args.crop else None
        res = optimize_bytes(
            raw_bytes,
            crop=crop,
            max_width=args.max_width,
            max_height=args.max_height,
            max_dim=args.max_dim,
            quality=args.quality,
            lossless=args.lossless,
            fmt=args.format,
            fast=False,
        )
    except Exception as exc:
        if not args.quiet:
            print(f"imgopt: {exc}", file=sys.stderr)
        return 1

    if args.output == "-":
        sys.stdout.buffer.write(res.data)
    elif args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(res.data)
    elif not args.no_copy:
        write_clipboard_image(res.data, FORMAT_MIME[res.fmt])
        notify(
            f"Copied {res.fmt.upper()} to clipboard",
            format_notify_summary(res.out_size, res.orig_bytes, len(res.data)),
            quiet=args.quiet,
        )

    if args.json:
        print(
            json.dumps(
                {
                    "format": res.fmt,
                    "quality": res.quality,
                    "lossless": res.lossless,
                    "orig_bytes": res.orig_bytes,
                    "out_bytes": len(res.data),
                    "savings_pct": round(res.savings_pct, 2),
                    "orig_size": list(res.orig_size),
                    "out_size": list(res.out_size),
                }
            )
        )
    elif not args.quiet and args.output != "-":
        print(
            f"{res.orig_size[0]}x{res.orig_size[1]} -> {res.out_size[0]}x{res.out_size[1]} | "
            f"{fmt_size(res.orig_bytes)} -> {fmt_size(len(res.data))} "
            f"({format_savings(res.orig_bytes, len(res.data))})"
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
