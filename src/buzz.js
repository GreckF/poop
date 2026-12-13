// WebAudio 合成的苍蝇嗡嗡声（无音频素材）：锯齿波 + 振幅/频率随机调制，音量随最近苍蝇距离变化
export class Buzz {
  constructor() { this.enabled = false; }
  setEnabled(v) {
    this.enabled = v;
    if (v && !this.ctx) {
      const ctx = new AudioContext();
      this.ctx = ctx;
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 190;
      const osc2 = ctx.createOscillator(); osc2.type = 'square'; osc2.frequency.value = 380;
      const g2 = ctx.createGain(); g2.gain.value = 0.25;
      const filt = ctx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 900; filt.Q.value = 0.8;
      const gain = ctx.createGain(); gain.gain.value = 0;
      osc.connect(filt); osc2.connect(g2).connect(filt); filt.connect(gain).connect(ctx.destination);
      osc.start(); osc2.start();
      Object.assign(this, { osc, osc2, gain, filt });
    }
    if (this.ctx) (v ? this.ctx.resume() : this.ctx.suspend());
  }
  update(swarm, camera) {
    if (!this.enabled || !this.ctx) return;
    const { d, speed } = swarm.nearestFlying(camera.position);
    const t = this.ctx.currentTime;
    const vol = Number.isFinite(d) ? Math.min(0.25, 0.12 / (d * d + 0.05)) : 0;
    const f = 175 + speed * 18 + Math.random() * 12;
    this.gain.gain.setTargetAtTime(vol, t, 0.05);
    this.osc.frequency.setTargetAtTime(f, t, 0.03);
    this.osc2.frequency.setTargetAtTime(f * 2.01, t, 0.03);
  }
}
