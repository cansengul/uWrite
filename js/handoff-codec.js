export const MAX_HANDOFF_CIPHER_BYTES=768*1024;
export const MAX_HANDOFF_REQUEST_BYTES=1024*1024;
const MAX_HANDOFF_UNCOMPRESSED_BYTES=4*1024*1024;
const AES_GCM_TAG_BYTES=16;

async function readStreamWithinLimit(stream,maxBytes,errorMessage){
  const reader=stream.getReader();
  const chunks=[];
  let total=0;
  while(true){
    const {done,value}=await reader.read();
    if(done) break;
    total+=value.byteLength;
    if(total>maxBytes){
      await reader.cancel();
      throw new Error(errorMessage);
    }
    chunks.push(value);
  }
  const result=new Uint8Array(total);
  let offset=0;
  for(const chunk of chunks){
    result.set(chunk,offset);
    offset+=chunk.byteLength;
  }
  return result;
}

export async function compressHandoffBackup(serializedBackup){
  if(typeof CompressionStream!=='function'){
    throw new Error('Dieser Browser unterstützt keine sichere Komprimierung für die Datenübertragung. Bitte aktualisiere den Browser.');
  }
  const source=new TextEncoder().encode(serializedBackup);
  if(source.byteLength>MAX_HANDOFF_UNCOMPRESSED_BYTES){
    throw new Error('Das Datenbackup ist zu groß, auch wenn es komprimiert wird.');
  }
  const stream=new Blob([source]).stream().pipeThrough(new CompressionStream('gzip'));
  const compressed=await readStreamWithinLimit(
    stream,
    MAX_HANDOFF_CIPHER_BYTES-AES_GCM_TAG_BYTES,
    'Das komprimierte Datenbackup überschreitet das bestehende Übertragungslimit.'
  );
  return compressed;
}

export async function decodeHandoffBackup(bytes){
  const compressed=bytes.length>=2&&bytes[0]===0x1f&&bytes[1]===0x8b;
  let decoded=bytes;
  if(compressed){
    if(typeof DecompressionStream!=='function'){
      throw new Error('Dieser Browser kann das komprimierte Datenbackup nicht öffnen. Bitte aktualisiere den Browser.');
    }
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    decoded=await readStreamWithinLimit(
      stream,
      MAX_HANDOFF_UNCOMPRESSED_BYTES,
      'Das entpackte Datenbackup überschreitet die zulässige Größe.'
    );
  }else if(bytes.byteLength>MAX_HANDOFF_UNCOMPRESSED_BYTES){
    throw new Error('Das Datenbackup überschreitet die zulässige Größe.');
  }
  return new TextDecoder().decode(decoded);
}
