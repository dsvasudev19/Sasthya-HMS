import { fmtTime, rupees } from '../lib/format'
import { methodLabel } from '../lib/money'
import { medName, type Entry, type Pack } from './rules'

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const row = (a: string, b: string, cls = '') => `<tr class="${cls}"><td>${esc(a)}</td><td class="r">${esc(b)}</td></tr>`
const when = (iso: string) => `${new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}, ${fmtTime(iso)}`

/** What every paper of a cut says first and last: that it is not the bill, and what to show to get it. */
const sheet = (p: Pack, title: string, no: string, at: string, body: string, foot: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(`${title} ${no}`)}</title><style>
@page{margin:4mm}body{font:13px/1.45 system-ui,"Noto Sans",sans-serif;color:#000;max-width:72mm;margin:0 auto}h1{font-size:15px;margin:0;text-align:center}p{margin:4px 0}.c{text-align:center}.t{border:1.5px solid #000;padding:4px;text-align:center;font-weight:700;margin:8px 0}.no{font-size:20px;font-weight:700;text-align:center;letter-spacing:.5px}table{width:100%;border-collapse:collapse;margin:6px 0}td{padding:2px 0;vertical-align:top}.r{text-align:right;white-space:nowrap}.s td{border-top:1px solid #000;font-weight:700}.f{border-top:1px dashed #000;margin-top:8px;padding-top:6px;font-size:12px}</style></head><body>
<h1>${esc(p.hospital.name)}</h1><p class="c">${esc(p.hospital.address)}${p.hospital.phone ? `<br>${esc(p.hospital.phone)}` : ''}</p><div class="t">${esc(title)}</div><p class="no">${esc(no)}</p><p class="c">${esc(when(at))}</p>${body}<div class="f">${foot}<p>Made without a connection by ${esc(p.person.name ?? '')}.</p></div></body></html>`

export function arrivalPaper(p: Pack, e: Entry): string {
  const v = p.visits.find((x) => x.after === e.clientId), who = p.patients.find((x) => x.id === v?.patientId), pay = e.payload['payment'] as { method: string; amountPaise: number } | undefined
  return sheet(p, pay ? 'Provisional token and receipt' : 'Provisional token', e.localNo, e.capturedAt,
    `<table>${row('Patient', who?.fullName ?? '')}${who?.patientNo ? row('Patient no.', who.patientNo) : ''}${row('Doctor', p.doctors.find((d) => d.id === v?.doctorId)?.name ?? 'Any available doctor')}${pay ? row(`Consultation fee, ${methodLabel(pay.method).toLowerCase()}`, rupees(pay.amountPaise), 's') : row('Consultation fee', 'Not paid yet')}</table>`,
    '<p>This is not the bill. The token number and the bill follow when the connection is back. Keep this paper: the number above finds both.</p>')
}
export function salePaper(p: Pack, e: Entry): string {
  const items = e.payload['items'] as { medicineId: string; qty: number; pricePaise: number; batches: { batchId: string; qty: number }[] }[], pay = (e.payload['payments'] as { method: string; amountPaise: number }[])[0], sub = items.reduce((s, i) => s + i.qty * i.pricePaise, 0), total = pay?.amountPaise ?? 0
  const who = (e.payload['customerName'] as string | undefined) ?? p.patients.find((x) => x.id === e.payload['patientId'] || (x.after && x.after === e.payload['after']))?.fullName ?? 'Walk-in customer'
  const lines = items.map((i) => { const m = p.medicines.find((x) => x.id === i.medicineId); return row(`${m ? medName(m) : 'Medicine'} × ${i.qty}`, rupees(i.qty * i.pricePaise)) + i.batches.map((b) => { const x = m?.batches.find((y) => y.id === b.batchId); return x ? `<tr><td colspan="2" style="font-size:11px">Batch ${esc(x.no)}, expires ${esc(x.expiry.slice(5, 7))}/${esc(x.expiry.slice(0, 4))}</td></tr>` : '' }).join('') }).join('')
  return sheet(p, 'Provisional slip, not a tax invoice', e.localNo, e.capturedAt,
    `<p>${esc(who)}${e.payload['prescriber'] ? `<br>Prescribed by ${esc(e.payload['prescriber'])}` : ''}</p><table>${lines}${sub !== total ? row('Discount', `- ${rupees(sub - total)}`) : ''}${row(`Paid, ${pay ? methodLabel(pay.method).toLowerCase() : 'nothing due'}`, rupees(total), 's')}</table>${p.hospital.licence ? `<p>Drug licence ${esc(p.hospital.licence)}</p>` : ''}`,
    '<p>The tax invoice is made when the connection is back. Ask for it with the number above. Returns are taken then too.</p>')
}
export const testPaper = (label: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test print</title></head><body style="font:14px system-ui;max-width:72mm;margin:0 auto;text-align:center"><p><b>Test print</b></p><p style="font-size:20px"><b>OFF-00-0000</b></p><p>${esc(label)}</p><p>₹ 1,234.50</p><p>If the number and the amount above can be read, the papers of an internet cut will print here too.</p></body></html>`

/** Straight to the printer through a hidden frame, as the ordinary papers go. Nothing is stored. */
export function printHtml(html: string) {
  const f = document.createElement('iframe'), url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; f.title = 'Paper to print'; f.src = url
  f.onload = () => { f.contentWindow?.focus(); f.contentWindow?.print(); setTimeout(() => { f.remove(); URL.revokeObjectURL(url) }, 60_000) }
  document.body.appendChild(f)
}
