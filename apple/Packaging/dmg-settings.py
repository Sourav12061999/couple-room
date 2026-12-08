# dmgbuild settings for the Mac installer disk image. The window shows the
# app on the left and Applications on the right, over dmg-background.png
# (dmgbuild adds dmg-background@2x.png for Retina screens).
#
# tools/package-mac-release.sh passes these with -D:
#   app         path to the signed "Couple Room.app"
#   background  path to dmg-background.png
#   volume_icon path to the .icns shown for the mounted disk
# Positions and window size match tools/make-mac-art.py.
import os.path

app = defines["app"]  # noqa: F821 (provided by dmgbuild)
app_name = os.path.basename(app)

format = "ULFO"
filesystem = "HFS+"
files = [app]
symlinks = {"Applications": "/Applications"}
# No hide_extensions: it sets a Finder flag on the bundle that strict signature
# checks reject. Finder hides ".app" by default anyway.
icon = defines["volume_icon"]  # noqa: F821
background = defines["background"]  # noqa: F821

window_rect = ((200, 140), (660, 420))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
icon_size = 128
text_size = 14
icon_locations = {
    app_name: (170, 200),
    "Applications": (490, 200),
}
