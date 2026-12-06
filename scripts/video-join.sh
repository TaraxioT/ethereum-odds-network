#!/usr/bin/env bash
# Joins the two recorded parts of the demo video into videos/final/odds-desk-demo.mp4:
# 1920x1080, H.264, 30 fps, +faststart, with a silent audio track (the owner records the voice over it).
# Run after `pnpm video`:  pnpm video:join   (or: scripts/video-join.sh part1.webm part2.webm [out.mp4])
set -euo pipefail
cd "$(dirname "$0")/.."

newest() { ls -t videos/out/*"$1"*/video.webm 2>/dev/null | head -1; }
PART1="${1:-$(newest storyline)}"
PART2="${2:-$(newest mcp)}"
OUT="${3:-videos/final/odds-desk-demo.mp4}"
# Seconds cut from the start of each part: the browser's first frames (blank page, feed loading) before the first card.
TRIM1="${TRIM1:-0.8}"
TRIM2="${TRIM2:-0.4}"
[ -f "$PART1" ] || { echo "No storyline recording. Run: pnpm video" >&2; exit 1; }
[ -f "$PART2" ] || { echo "No MCP recording. Run: pnpm video" >&2; exit 1; }
mkdir -p "$(dirname "$OUT")"

FIT="scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x05070a,fps=30,setsar=1,format=yuv420p"
ffmpeg -v error -y -i "$PART1" -i "$PART2" -f lavfi -i anullsrc=channel_layout=stereo:sample_rate=48000 \
  -filter_complex "[0:v]trim=start=${TRIM1},setpts=PTS-STARTPTS,${FIT}[a];[1:v]trim=start=${TRIM2},setpts=PTS-STARTPTS,${FIT}[b];[a][b]concat=n=2:v=1:a=0[v]" \
  -map "[v]" -map 2:a -shortest \
  -c:v libx264 -preset slow -crf 18 -profile:v high -pix_fmt yuv420p -r 30 \
  -c:a aac -b:a 128k -movflags +faststart "$OUT"

echo "$OUT"
ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,r_frame_rate -of csv=p=0 "$OUT"
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT")
printf 'duration: %d:%02d (%.1f s)\n' "$((${DUR%.*} / 60))" "$((${DUR%.*} % 60))" "$DUR"
