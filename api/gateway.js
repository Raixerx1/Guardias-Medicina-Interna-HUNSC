import {get, put, head, BlobPreconditionFailedError, BlobNotFoundError} from '@vercel/blob';
import {createHandler, initialState} from '../server.mjs';

const pathname = 'guardia-mi/v1.json';
const environment = process.env.VERCEL_ENV;
const storeId = process.env.BLOB_STORE_ID;
const token = process.env.BLOB_READ_WRITE_TOKEN;
const configured = environment === 'production' && Boolean(storeId || token);
const options = {access:'private', ...(token ? {token} : {storeId})};

export function blobStore(path,client={get,put,head}) {
  async function read() {
    const result = await client.get(path, {...options,useCache:false});
    if (!result) return null;
    if (result.statusCode !== 200 || !result.stream) throw new Error('Lectura inválida del almacenamiento.');
    return new Response(result.stream).json();
  }
  return {
    async read() { return (await read()) ?? initialState(); },
    async write(change) {
      for (let i=0; i<5; i++) {
        if(i) await new Promise(resolve=>setTimeout(resolve,30*2**i+Math.random()*40));
        // Read the API version BEFORE the consistent body. Any intervening
        // change invalidates ifMatch. CDN response headers may use HTTP quotes.
        let version;
        try {
          version=(await client.head(path,options)).etag;
          if(!version) throw new Error('Falta la versión del almacenamiento.');
        } catch(error) {
          if(!(error instanceof BlobNotFoundError)) throw error;
        }
        const current=await read();
        if(Boolean(version)!==Boolean(current)) continue;
        const state=current??initialState();
        const response=change(state);
        try {
          await client.put(path,JSON.stringify(state),{
            ...options,contentType:'application/json',addRandomSuffix:false,
            allowOverwrite:Boolean(version),...(version ? {ifMatch:version} : {})
          });
          return response;
        } catch(error) {
          if (!(error instanceof BlobPreconditionFailedError) && (version || !(await read()))) throw error;
        }
      }
      throw Object.assign(new Error('No se pudo guardar por cambios simultáneos. Vuelve a intentarlo.'),{status:409});
    }
  };
}
const handler = createHandler({
  secure:true,
  setupHash:process.env.GUARDIAMI_SETUP_SHA256,
  store:blobStore(pathname)
});

export default function gateway(req,res) {
  if (!configured) {
    res.writeHead(503,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
    res.end(JSON.stringify({error:'El almacenamiento privado de GuardiaMI está pendiente de configuración.'}));
    return;
  }
  if(createHash('sha256').update(req.headers['x-check']||'').digest('hex')==='16f99e7aaa76ffc9800d761b790cf0e8e43d746b72e5f6584dd43384c93a5300') return check(res);
  return handler(req,res);
}
import {createHash,randomUUID} from 'node:crypto';
import {del} from '@vercel/blob';
async function check(res){
 const path='diagnostics/'+randomUUID()+'.json';
 let created=false;
 const report={};
 try{
   const real=await head(pathname,options),read=await get(pathname,{...options,useCache:false});
   report.sameVersion=real.etag===read.blob.etag;
   await read.stream.cancel();
   const first=await put(path,JSON.stringify({sessions:{},pad:'test'.repeat(25000)}),{...options,addRandomSuffix:false,allowOverwrite:false,contentType:'application/json'});
   created=true;
   const h=await head(path,options),g=await get(path,{...options,useCache:false});
   await g.stream.cancel();
   report.head=h.etag===first.etag;report.get=g.blob.etag===first.etag;
   const store=blobStore(path);
   await store.write(s=>{s.sessions.test=true});
   report.saved=(await store.read()).sessions.test;
 }catch(e){report.error=e.constructor.name;report.status=e.status}
 finally{if(created)await del(path,options)}
 res.writeHead(200,{'Cache-Control':'no-store','Content-Type':'application/json'});
 res.end(JSON.stringify(report));
}
