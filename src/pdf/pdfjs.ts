// pdf.js, chargé à la demande (import d'un PDF, affichage de la page d'origine).
export async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist')
  const { default: workerSrc } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc
  return pdfjs
}
