// The machine running the server: GPU, CPU, RAM and what it can train.
// Shown on the train and settings pages.
import { esc, icon } from './core.js';

export function hostCard(h, compact = false) {
  const g = h.gpu, gl = h.gpu_live;
  const row = (k, v) => `<tr><td class="muted small" style="width:38%">${k}</td><td class="small">${v}</td></tr>`;
  const vramTier = !g ? 'ไม่มี GPU: เทรนได้แต่ช้ามาก ใช้ทดสอบโมเดลได้'
    : g.vram_gb >= 10 ? 'เทรน n / s / m ที่ 640 ได้สบาย · l / x ต้องลด batch'
    : g.vram_gb >= 6 ? 'เทรน n / s ได้สบาย · m ต้องลด batch' : 'เหมาะกับ n · batch เล็ก';
  return `<table class="tbl" style="font-size:14px"><tbody>
    ${row('GPU', g ? `<b>${esc(g.name)}</b> · ${g.vram_gb} GB` : '<span style="color:var(--warn)">ไม่พบ (ใช้ CPU)</span>')}
    ${gl ? row('ใช้งานตอนนี้', `${gl.util}% · ${gl.mem_used_gb}/${gl.mem_total_gb} GB · ${gl.temp}°C`) : ''}
    ${row('CPU', `${esc(h.cpu)}${h.cores ? ` · ${h.cores} คอร์ / ${h.threads} เธรด` : ''}`)}
    ${row('RAM', h.ram_gb ? `${h.ram_used_gb ?? '?'} / ${h.ram_gb} GB` : '–')}
    ${compact ? '' : row('ดิสก์ว่าง', `${h.disk_free_gb} / ${h.disk_total_gb} GB`)}
    ${compact ? '' : row('ซอฟต์แวร์', `Python ${h.python} · PyTorch ${esc(h.torch)} · Ultralytics ${esc(h.ultralytics)}${g ? ' · CUDA ' + g.cuda : ''}`)}
    ${compact ? '' : row('เครื่อง', `${esc(h.hostname)} · ${esc(h.os)}`)}
  </tbody></table><div class="note info" style="margin-top:10px">${icon('cpu')}<span>${vramTier}</span></div>`;
}
