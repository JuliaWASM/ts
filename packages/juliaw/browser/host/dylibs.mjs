// This file is a part of Julia. License is MIT: https://julialang.org/license

import { ModuleReader } from './code-install.mjs';

export const libraryABI = 3;
const dependencies = new Map([['libmpfr.wasm', 'libgmp.wasm'], ['libklu.wasm', 'libbtf.wasm']]);
const wrapped = new Set(['close', 'mmap', 'munmap', 'raise']);
const gmpExceptions = new Set(['__gmp_divide_by_zero', '__gmp_sqrt_of_negative',
  '__gmp_overflow_in_mpz', '__gmp_exception', '__gmp_invalid_operation']);
const decoder = new TextDecoder();
const encoder = new TextEncoder();

export function libraryNames(module) {
  return WebAssembly.Module.exports(module).flatMap(({ name }) => {
    if (!name.startsWith('__jl_dylib_')) return [];
    const match = /^__jl_dylib_v3_([0-9]+)_(lib[A-Za-z0-9_]+)$/.exec(name);
    if (!match) throw new Error(`unsupported library interface ${name}`);
    return [{ binding: name, order: Number(match[1]), file: match[2] + '.wasm' }];
  }).sort((a, b) => a.order - b.order);
}

function string(reader) {
  return decoder.decode(reader.section().view);
}

function layout(module) {
  const [section] = WebAssembly.Module.customSections(module, 'dylink.0');
  if (!section) throw new Error('expected dylink.0');
  const input = new ModuleReader(new DataView(section));
  if (input.byte() !== 1) throw new Error('missing dylink.0 memory info');
  const info = input.section();
  const bytes = info.u32(), align = info.u32(), slots = info.u32(), tableAlign = info.u32();
  if (align > 31 || tableAlign > 31 || !info.done()) throw new Error('invalid dylink.0 layout');
  const weak = new Set();
  while (!input.done()) {
    const id = input.byte(), part = input.section();
    if (id === 2 && part.u32() === 0) continue;
    if (id !== 3 && id !== 4) throw new Error(`unsupported dylink.0 subsection ${id}`);
    for (let n = part.u32(); n; --n) {
      const ns = id === 4 ? string(part) : '';
      const name = string(part), flags = part.u32();
      if (flags & 0x100) throw new Error(`unsupported TLS symbol ${name}`);
      if (flags & ~0x7f) throw new Error(`unsupported symbol flags for ${name}`);
      if (id === 4 && (flags & 1)) weak.add(ns + ':' + name);
    }
  }
  return { bytes, alignment: 2 ** align, slots, tableAlignment: 2 ** tableAlign, weak };
}

// Wasm reflection exposes export kinds but not function types.
function functionTypes(bytes) {
  const input = new ModuleReader(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  input.pos = 8;
  const types = [], funcs = [], imports = new Map(), exports = new Map();
  while (!input.done()) {
    const id = input.byte(), part = input.section();
    if (id > 7 && id !== 13) break;
    if (![1, 2, 3, 7].includes(id)) continue;
    for (let n = part.u32(); n; --n) {
      if (id === 1) {
        if (part.byte() !== 0x60) throw new Error('expected a C function type');
        const vector = () => Array.from({ length: part.u32() }, () => part.byte());
        const params = vector(), results = vector();
        const letters = v => v.map(t => 'ijfd'[127 - t] ?? '?').join('');
        const signature = (letters(results) || 'v') + letters(params);
        types.push({ params, results, signature: results.length > 1 || signature.includes('?') ? null : signature });
      } else if (id === 2) {
        const key = string(part) + ':' + string(part), kind = part.byte();
        if (kind === 0) {
          const type = types[part.u32()];
          imports.set(key, type);
          funcs.push(type);
        } else if (kind === 1 || kind === 2) {
          if (kind === 1) part.byte();
          const flags = part.u32();
          if (flags & 2) throw new Error('shared memory is unsupported');
          part.leb(64);
          if (flags & 1) part.leb(64);
        } else {
          part.byte();
          part.u32();
        }
      } else if (id === 3) funcs.push(types[part.u32()]);
      else {
        const name = string(part), kind = part.byte(), index = part.u32();
        if (kind === 0) exports.set(name, funcs[index]);
      }
    }
  }
  return { imports, exports };
}

const leb = n => n < 128 ? [n] : [(n & 127) | 128, ...leb(n >>> 7)];
const vector = a => [...leb(a.length), ...a];
const header = [0, 97, 115, 109, 1, 0, 0, 0];
const functionType = ({ params, results }) => [0x60, ...vector(params), ...vector(results)];

function trap(type) {
  const code = Uint8Array.of(...header, 1, ...vector([1, ...functionType(type)]),
    3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 5, 1, 3, 0, 0, 11);
  return new WebAssembly.Instance(new WebAssembly.Module(code)).exports.f;
}

// jl_ffi_call_adapter_t takes a table slot and a pointer to eight-byte argument slots.
// The indirect call must stay in Wasm across JSPI suspension.
function callAdapter(type, is64, memory, table) {
  const ptr = is64 ? 0x7e : 0x7f, flags = is64 ? 4 : 0;
  const types = [2, ...functionType(type), 0x60, 2, ptr, ptr, 1, 0x7e];
  const imports = [2, 0, 1, 109, 2, flags, 0, 0, 1, 116, 1, 0x70, flags, 0];
  const body = [0];
  for (const [i, t] of type.params.entries())
    body.push(0x20, 1, 0x28 + (0x7f - t), 2, ...leb(i * 8));
  body.push(0x20, 0, 0x11, 0, 0);
  switch (type.results[0]) {
    case undefined: body.push(0x42, 0); break;
    case 0x7f: body.push(0xad); break;
    case 0x7d: body.push(0xbc, 0xad); break;
    case 0x7c: body.push(0xbd); break;
  }
  body.push(11);
  const bytes = Uint8Array.of(...header, 1, ...vector(types), 2, ...vector(imports),
    3, 2, 1, 1, 7, 5, 1, 1, 102, 0, 0, 10, ...vector([1, ...vector(body)]));
  return new WebAssembly.Instance(new WebAssembly.Module(bytes), { '': { m: memory, t: table } }).exports.f;
}

export function compileLibraries(module, read) {
  return libraryNames(module).map(({ file, binding }) => {
    try {
      const bytes = read(file);
      return { file, binding, bytes, module: new WebAssembly.Module(bytes) };
    } catch (error) {
      throw new Error(`${file}: ${error.message}`, { cause: error });
    }
  });
}

export function bindLibraries(main, is64, libraries) {
  const constructors = [];
  if (!libraries.length) return async () => {};
  const { memory, __indirect_function_table: table } = main;
  const word = is64 ? BigInt : Number;
  const width = is64 ? 8 : 4;
  const type = is64 ? 'i64' : 'i32';
  const address = value => is64 ? Number(value) : value >>> 0;
  const providers = new Map(), indices = new Map();
  const align = (n, a) => Math.ceil(n / a) * a;
  function seed(start) {
    for (let i = start; i < Number(table.length); ++i) {
      const fn = table.get(word(i));
      if (fn && !indices.has(fn)) indices.set(fn, word(i));
    }
  }
  // A command export may be a wrapper distinct from the C function in the table.
  const command = new Map();
  {
    const data = new Uint8Array(memory.buffer);
    const view = new DataView(memory.buffer);
    const read = p => is64 ? Number(view.getBigUint64(p, true)) : view.getUint32(p, true);
    for (let p = address(main.__jl_command_functions.value); read(p); p += 2 * width) {
      const name = read(p);
      command.set(decoder.decode(data.subarray(name, data.indexOf(0, name))), word(read(p + width)));
    }
  }
  function slot(fn) {
    if (!indices.has(fn)) indices.set(fn, table.grow(word(1), fn));
    return indices.get(fn);
  }
  function allocate(size) {
    const p = address(main.calloc(word(1), word(size)));
    if (!p) throw new Error('cannot allocate library storage');
    return p;
  }
  for (const { binding, file, module, bytes: binary } of libraries) {
    try {
      const { bytes, alignment, slots, tableAlignment, weak } = layout(module);
      const types = functionTypes(binary);
      const base = align(allocate(bytes + alignment), alignment);
      const got = { 'GOT.func': Object.create(null), 'GOT.mem': Object.create(null) };
      const env = Object.create(null);
      Object.assign(env, { memory, __indirect_function_table: table, __memory_base: word(base),
        __stack_pointer: main.__stack_pointer, __c_longjmp: main.__c_longjmp });
      const dependency = providers.get(dependencies.get(file));
      for (const { module: ns, name, kind } of WebAssembly.Module.imports(module)) {
        if (ns === 'env' && (name in env || name === '__table_base')) continue;
        const key = ns + ':' + name;
        const symbol = wrapped.has(name) ? '__wrap_' + name : name;
        const local = main[symbol];
        const value = local ?? dependency?.get(name);
        const missing = value === undefined;
        // lld records GOT imports under the symbol's original namespace.
        const optional = weak.has(key) || (Object.hasOwn(got, ns) && weak.has('env:' + name));
        if (missing && !optional) throw new Error(`missing import ${ns}.${name}`);
        if (ns === 'env' && kind === 'function') env[name] = missing ? trap(types.imports.get(key)) : value;
        else if (Object.hasOwn(got, ns)) {
          const fn = ns === 'GOT.func';
          if (!missing && (fn ? typeof value !== 'function' : !(value instanceof WebAssembly.Global)))
            throw new Error(`incompatible import ${ns}.${name}`);
          const p = missing ? word(0) : !fn ? value.value : local ? command.get(symbol) : slot(value);
          if (p === undefined) throw new Error(`missing command address for ${symbol}`);
          got[ns][name] = new WebAssembly.Global({ value: type, mutable: true }, p);
        } else throw new Error(`unsupported import ${ns}.${name}`);
      }
      const first = align(Number(table.length), tableAlignment);
      table.grow(word(first + slots - Number(table.length)));
      env.__table_base = word(first);
      const { exports } = new WebAssembly.Instance(module, { env, ...got });
      seed(first);
      exports.__wasm_apply_data_relocs?.();
      const symbols = new Map();
      providers.set(file, symbols);
      for (const [name, value] of Object.entries(exports)) {
        if (name.startsWith('__wasm_')) continue;
        if (typeof value === 'function') symbols.set(name, value);
        else if (value instanceof WebAssembly.Global)
          symbols.set(name, new WebAssembly.Global({ value: type }, word(base) + value.value));
      }
      let view = new DataView(memory.buffer);
      const data = new Uint8Array(memory.buffer);
      const read = p => is64 ? Number(view.getBigUint64(p, true)) : view.getUint32(p, true);
      const write = (p, n) => is64 ? view.setBigUint64(p, BigInt(n), true) : view.setUint32(p, n, true);
      const start = address(main[binding].value), extra = read(start);
      const extras = new Map(symbols);
      for (let p = start + width; read(p); p += 3 * width) {
        const name = decoder.decode(data.subarray(read(p), data.indexOf(0, read(p))));
        const dest = read(p + width), kind = read(p + 2 * width);
        const target = file === 'libgmp.wasm' && gmpExceptions.has(name) ? '__wrap_' + name : name;
        const value = symbols.get(target);
        extras.delete(target);
        if (value === undefined && (kind & 2)) {
          console.warn(`${file}: optional export ${name} unavailable`);
          continue;
        }
        const fn = kind & 1;
        if (fn ? typeof value !== 'function' : !(value instanceof WebAssembly.Global))
          throw new Error(`missing or incompatible export ${name}`);
        write(dest, fn ? slot(value) : value.value);
      }
      if (extra && extras.size) {
        // jl_linked_extra_t points to five-word jl_linked_symbol_t records.
        const records = [];
        let size = 0;
        for (const [name, value] of extras) {
          const fn = typeof value === 'function';
          const sig = fn && types.exports.get(name).signature;
          if (fn && !sig) continue;
          const text = encoder.encode(name + '\0' + (sig ? sig + '\0' : ''));
          records.push({ name, text, sig, value: fn ? slot(value) : value.value });
          size += text.length;
        }
        const stride = 5 * width, block = allocate(size + stride * records.length);
        view = new DataView(memory.buffer);
        write(extra, block);
        write(extra + width, records.length);
        let p = block, str = block + stride * records.length;
        for (const { name, text, sig, value } of records) {
          new Uint8Array(memory.buffer, str, text.length).set(text);
          write(p, str);
          write(p + width, value);
          str += text.length;
          if (sig) {
            const key = word(str - sig.length - 1);
            write(p + 2 * width, key);
            const register = main.jl_wasi_register_adapter;
            if (register && !register(key, word(0))) {
              const adapter = callAdapter(types.exports.get(name), is64, memory, table);
              if (!register(key, slot(adapter))) throw new Error('cannot register call adapter');
              view = new DataView(memory.buffer);
            }
          }
          write(p + 4 * width, 1);
          p += stride;
        }
      }
      if (!exports.__wasm_call_ctors) throw new Error('missing __wasm_call_ctors');
      constructors.push([file, WebAssembly.promising(exports.__wasm_call_ctors)]);
    } catch (error) {
      throw new Error(`${file}: ${error.message}`, { cause: error });
    }
  }
  return async () => {
    for (const [file, run] of constructors) {
      try { await run(); }
      catch (error) { throw new Error(`${file}: constructor: ${error.message}`, { cause: error }); }
    }
  };
}
