#!/bin/sh
set -eu

font=${FONT_FILE:-/System/Library/Fonts/Menlo.ttc}
output=${1:-public/media/sync-test.mp4}

# The clip has no camera, screen, audio, or other recorded input.
"${FFMPEG:-ffmpeg}" -hide_banner -loglevel error -n \
  -f lavfi -i 'color=c=0x171827:s=480x270:r=24:d=90' \
  -f lavfi -i 'color=c=0xDCC6FF:s=12x6:r=24:d=90' \
  -filter_complex "
    [0:v]drawbox=x=52:y=225:w=376:h=6:c=0x3D405C:t=fill,
      drawbox=x=52:y=45:w=12:h=12:c=0xDCC6FF:t=fill:enable='lt(mod(t,1),0.125)',
      drawtext=fontfile=$font:text='COUPLE WATCH ROOM':fontsize=16:fontcolor=0xBDB9D4:x=(w-tw)/2:y=49,
      drawtext=fontfile=$font:timecode='00\:00\:00\:00':rate=24:fontsize=50:fontcolor=0xF8F0E8:x=(w-tw)/2:y=104,
      drawtext=fontfile=$font:text='SYNC TEST  /  24 FPS':fontsize=13:fontcolor=0xBDB9D4:x=(w-tw)/2:y=177[plate];
    [plate][1:v]overlay=x='52+364*t/90':y=225
  " \
  -an -c:v libx264 -profile:v baseline -level:v 3.0 -pix_fmt yuv420p \
  -preset medium -crf 25 -g 24 -movflags +faststart \
  -metadata title='Couple Watch Room Sync Test' "$output"
