#!/bin/bash
# Downloads the public-domain music and cover art the demo player uses (not kept in git).
#   Michael Laucke, Satie: Gymnopédies No. 1 and No. 2 (public domain, Wikimedia Commons)
#   Suzanne Valadon, Portrait of Erik Satie (public domain, Wikimedia Commons)
set -e
D="$(dirname "$(readlink -f "$0")")/media"; mkdir -p "$D"; cd "$D"
A="demo-script/1.0"
curl -sL -A "$A" -o laucke1.flac "https://upload.wikimedia.org/wikipedia/commons/a/a6/Satie_Gymnopedie_No_1_performed_by_Michael_Laucke.flac"
curl -sL -A "$A" -o laucke2.flac "https://upload.wikimedia.org/wikipedia/commons/3/3d/Satie_Gymnopedie_No_2_performed_by_Michael_Laucke.flac"
curl -sL -A "$A" -o valadon.jpg "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Suzanne_Valadon_-_Portrait_d%27Erik_Satie.jpg/960px-Suzanne_Valadon_-_Portrait_d%27Erik_Satie.jpg"
python3 -c "
from PIL import Image; im=Image.open('valadon.jpg').convert('RGB'); w,h=im.size; s=min(w,h); t=int((h-s)*0.25)
im.crop(((w-s)//2,t,(w-s)//2+s,t+s)).resize((512,512)).save('cover.png')"
echo "media ready in $D"
