// Keep transient CDN addresses and signatures in the worker. Never include them
// in API requests, logs or storage. A partial replacement would lose photos.
function valid(source) {
  const url = new URL(source);
  return url.protocol === 'https:' && url.hostname.endsWith('.fbcdn.net') &&
    !url.port && !url.username && !url.password;
}
async function resize(source) {
  const response = await fetch(source,{
    credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', cache:'no-store',
    signal:AbortSignal.timeout(8000)
  });
  if (!response.ok || !/^image\/(jpeg|png|webp|avif)$/i.test(response.headers.get('content-type')?.split(';')[0]))
    throw new Error();
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8_000_000) throw new Error();
    chunks.push(chunk);
  }
  const image = await createImageBitmap(new Blob(chunks,{type:response.headers.get('content-type')}));
  try {
    const scale = Math.min(1,1600 / Math.max(image.width,image.height));
    const canvas = new OffscreenCanvas(Math.round(image.width * scale),Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const blob = await canvas.convertToBlob({type:'image/jpeg',quality:0.9});
    if (blob.type !== 'image/jpeg' || blob.size > 8_000_000) throw new Error();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let raw = '';
    for (let i=0;i<bytes.length;i+=16384) raw += String.fromCharCode(...bytes.subarray(i,i+16384));
    return 'data:image/jpeg;base64,' + btoa(raw);
  } finally { image.close(); }
}
export async function importGallery(urls,budget) {
  try {
    if (!urls?.length || urls.length > 10 || new Set(urls).size !== urls.length || !urls.every(valid)) return [];
    const photos = [];
    let left = budget.left;
    for (const source of urls) {
      const data = await resize(source);
      left -= data.length;
      if (left < 0) return [];
      photos.push(data);
    }
    budget.left = left;
    return photos;
  } catch { return []; }
}
