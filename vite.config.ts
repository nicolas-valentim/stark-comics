import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

/** Gera o service worker com a lista exata de arquivos do build (precache). */
function serviceWorker(): Plugin {
  return {
    name: 'stark-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const publicFiles = [
        'manifest.webmanifest',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/maskable-512.png',
        'icons/emblem.png',
      ];
      const hash = createHash('sha256');
      for (const f of files) {
        const item = bundle[f];
        hash.update(f).update(item.type === 'chunk' ? item.code : item.source);
      }
      for (const f of publicFiles) hash.update(readFileSync(`public/${f}`));
      const list = ['./', ...files.filter((f) => f !== 'index.html'), ...publicFiles];
      const source = readFileSync('src/sw.template.js', 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(list));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

/**
 * O unrar compilado monta funções com `new Function`, o que obrigaria a liberar 'unsafe-eval'
 * na política de segurança. Troca essas duas funções por equivalentes com closures.
 */
function unrarWithoutEval(): Plugin {
  const NAMED = `function createNamedFunction(name,body){return function(){return body.apply(this,arguments)}}`;
  const INVOKER = `function craftInvokerFunction(humanName,argTypes,classType,invoker,fn){
    var argCount=argTypes.length;
    if(argCount<2)throwBindingError("argTypes array size mismatch!");
    var isMethod=argTypes[1]!==null&&classType!==null;
    var needsStack=argTypes.slice(1).some(function(t){return t!==null&&t.destructorFunction===undefined});
    var returns=argTypes[0].name!=="void";
    return function(){
      if(arguments.length!==argCount-2)throwBindingError("function "+humanName+" called with "+arguments.length+" arguments, expected "+(argCount-2));
      var destructors=needsStack?[]:null,wired=[fn];
      if(isMethod)wired.push(argTypes[1].toWireType(destructors,this));
      for(var i=0;i<argCount-2;++i)wired.push(argTypes[i+2].toWireType(destructors,arguments[i]));
      var rv=invoker.apply(null,wired);
      if(needsStack)runDestructors(destructors);
      else for(var j=isMethod?1:2;j<argCount;++j)if(argTypes[j].destructorFunction!==null)argTypes[j].destructorFunction(wired[j-(isMethod?0:1)]);
      if(returns)return argTypes[0].fromWireType(rv);
    };
  }`;
  const swap = (code: string, from: string, to: string, body: string) => {
    const a = code.indexOf(from);
    const b = code.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error(`node-unrar-js mudou: "${from}" não encontrado. Revise unrarWithoutEval.`);
    return code.slice(0, a) + body + code.slice(b);
  };
  return {
    name: 'unrar-without-eval',
    transform(code, id) {
      if (!/node-unrar-js[\\/]esm[\\/]js[\\/]unrar\.js/.test(id)) return;
      let out = swap(code, 'function createNamedFunction(', 'function extendError(', NAMED);
      out = swap(out, 'function craftInvokerFunction(', 'function __embind_register_class_function(', INVOKER);
      return { code: out, map: null };
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwind(), serviceWorker()],
  worker: { format: 'es', plugins: () => [unrarWithoutEval()] },
  optimizeDeps: { exclude: ['node-unrar-js'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  server: { proxy: { '/api': 'http://localhost:8787' } },
});
