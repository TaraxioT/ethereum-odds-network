# Lays the owner's voice-over onto the joined demo video, one recorded line per scene, and holds a still
# frame where a line runs longer than its scene. Times are for the v5 take of 6 December 2026: S = scene starts in
# videos/final/odds-desk-demo.mp4, seg = each line's span in the recording (found from its silent gaps), hold =
# the frame to hold. Re-measure all three after a retake or a new recording.
# Run: python3 scripts/video-voice.py path/to/recording.m4a   ->  videos/final/odds-desk-demo-voiced.mp4
import subprocess, sys
V='videos/final/odds-desk-demo.mp4'; A=sys.argv[1]; OUT='videos/final/odds-desk-demo-voiced.mp4'
S=[0,8.6,19.4,27.2,42.4,65.7,85.7,104.5,115.5]; END=122.1
seg=[(0.40,11.65),(15.85,26.65),(30.55,38.03),(42.95,56.27),(60.60,84.03),(88.90,110.40),(114.13,128.65),(132.50,143.36),(146.99,156.29)]
hold={0:4.0}
N=len(S); lead=[0.5]+[0.2]*(N-1); tail=0.35
ends=S[1:]+[END]
extra=[]; 
for i in range(N):
    need=lead[i]+(seg[i][1]-seg[i][0])+tail-(ends[i]-S[i])
    extra.append(round(max(0,need),2))
pieces=[]
for i in range(N):
    if extra[i]>0:
        h=hold.get(i, ends[i]-0.1)
        pieces.append((S[i],h,extra[i])); pieces.append((ends[i] and h,ends[i],0))
    else: pieces.append((S[i],ends[i],0))
pieces=[p for p in pieces if p[1]-p[0]>0.01]
f=[f"[0:v]split={len(pieces)}"+''.join(f'[v{k}]' for k in range(len(pieces)))]
for k,(a,b,x) in enumerate(pieces):
    t=f"[v{k}]trim=start={a}:end={b},setpts=PTS-STARTPTS"
    if x: t+=f",tpad=stop_mode=clone:stop_duration={x}"
    f.append(t+f"[p{k}]")
f.append(''.join(f'[p{k}]' for k in range(len(pieces)))+f"concat=n={len(pieces)}:v=1:a=0[v]")
off=0; starts=[]
for i in range(N): starts.append(S[i]+off); off+=extra[i]
total=END+off
f.append(f"[1:a]highpass=f=70,asplit={N}"+''.join(f'[a{i}]' for i in range(N)))
for i,(a,b) in enumerate(seg):
    d=int(round((starts[i]+lead[i])*1000))
    f.append(f"[a{i}]atrim=start={a}:end={b},asetpts=PTS-STARTPTS,afade=t=in:d=0.04,afade=t=out:st={b-a-0.06:.2f}:d=0.06,adelay={d}|{d}[b{i}]")
f.append(''.join(f'[b{i}]' for i in range(N))+f"amix=inputs={N}:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,apad=whole_dur={total:.2f}[a]")
cmd=['ffmpeg','-v','error','-y','-i',V,'-i',A,'-filter_complex',';'.join(f),'-map','[v]','-map','[a]','-c:v','libx264','-preset','slow','-crf','18','-pix_fmt','yuv420p','-r','30','-c:a','aac','-b:a','192k','-ar','48000','-movflags','+faststart','-t',f'{total:.2f}',OUT]
subprocess.run(cmd,check=True)
print('extra',extra,'total',round(total,2))
for i in range(N): print(i, f"{int(starts[i]//60)}:{starts[i]%60:05.2f}", 'voice', round(starts[i]+lead[i],2),'-',round(starts[i]+lead[i]+seg[i][1]-seg[i][0],2))
