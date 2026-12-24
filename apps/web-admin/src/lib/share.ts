import { toast } from '../components/ui'
import { fetchBlobUrl } from './api'

/** Hands a protected PDF to whatever the device offers for sending files (WhatsApp, mail, a nearby phone). A computer without that gets the file to attach by hand. */
export async function sharePdf(path: string, name: string, title: string): Promise<void> {
  const { url } = await fetchBlobUrl(path)
  try {
    const file = new File([await (await fetch(url)).blob()], name, { type: 'application/pdf' })
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title }) } catch (e) { if ((e as Error).name !== 'AbortError') throw e }
      return
    }
    const a = document.createElement('a')
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
    toast('This computer cannot send files by itself, so the PDF was downloaded. Attach it to your message.')
  } finally { setTimeout(() => URL.revokeObjectURL(url), 10_000) }
}
