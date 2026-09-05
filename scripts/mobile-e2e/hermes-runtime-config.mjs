import crypto from 'node:crypto';
import { opcodes } from './hermes-98-opcodes.mjs';

const reject = () => { throw new Error('PACKAGED_CONFIG_REPRESENTATION_UNSUPPORTED'); };

// Pinned Hermes v250829098.0.17 / HBC 98. Read only the literal tables needed
// here and decode selected functions using the pinned opcode operand layouts.
// Format: include/hermes/BCGen/HBC/BytecodeFileFormat.h and
// include/hermes/BCGen/SerializedLiteralGenerator.h in that Hermes tag.
export function readHermesLiteralTables(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 148 || bytes.length > 64 * 1024 * 1024
      || bytes.readBigUInt64LE(0) !== 0x1f1903c103bc1fc6n
      || bytes.readUInt32LE(8) !== 98 || bytes.readUInt32LE(32) !== bytes.length
      || !crypto.createHash('sha1').update(bytes.subarray(0, -20)).digest().equals(bytes.subarray(-20))) reject();
  const count = (offset) => bytes.readUInt32LE(offset);
  if (count(40) === 0 || count(40) > 100000 || count(52) > 300000
      || count(36) >= count(40) || count(48) > count(52) || count(56) > count(52) || count(88) > 100000
      || count(96) !== 0 || count(100) !== 0 || bytes[112] !== 0
      || bytes.subarray(113, 128).some((value) => value !== 0)) reject();
  let cursor = 128;
  const section = (size) => {
    cursor = Math.ceil(cursor / 4) * 4;
    if (!Number.isSafeInteger(size) || size < 0 || cursor + size > bytes.length - 20) reject();
    const result = bytes.subarray(cursor, cursor + size);
    cursor += size;
    return result;
  };
  section(count(40) * 12);
  section(count(44) * 4);
  section(count(48) * 4);
  const shortStrings = section(count(52) * 4);
  const overflow = section(count(56) * 8);
  const storage = section(count(60));
  const values = section(count(80));
  const keys = section(count(84));
  const shapes = section(count(88) * 8);
  const strings = [];
  let decodedStringBytes = 0;
  let instructionBudget = 150000;
  let literalBudget = 300000;
  for (let index = 0; index < count(52); index += 1) {
    const entry = shortStrings.readUInt32LE(index * 4);
    let offset = (entry >>> 1) & 0x7fffff;
    let length = entry >>> 24;
    if (length === 255) {
      if (offset * 8 + 8 > overflow.length) reject();
      length = overflow.readUInt32LE(offset * 8 + 4);
      offset = overflow.readUInt32LE(offset * 8);
    }
    const size = length * (entry & 1 ? 2 : 1);
    decodedStringBytes += size;
    if (offset + size > storage.length || decodedStringBytes > 128 * 1024 * 1024) reject();
    strings.push(storage.subarray(offset, offset + size).toString(entry & 1 ? 'utf16le' : 'latin1'));
  }
  const literals = (buffer, offset, length) => {
    // Charge keys and values before allocating, including repeated reads of
    // the same shape. The budget belongs to this complete bytecode inspection.
    if (length > literalBudget) reject();
    literalBudget -= length;
    const result = [];
    while (result.length < length) {
      if (offset >= buffer.length) reject();
      const tag = buffer[offset++];
      if (tag & 0x80 && offset >= buffer.length) reject();
      const run = tag & 0x80 ? ((tag & 15) << 8) | buffer[offset++] : tag & 15;
      if (run === 0 || result.length + run > length) reject();
      for (let index = 0; index < run; index += 1) {
        const type = tag & 0x70;
        const size = { 0: 0, 16: 0, 32: 0, 48: 8, 64: 4, 80: 2, 96: 0, 112: 4 }[type];
        if (offset + size > buffer.length) reject();
        let value;
        if (type === 64 || type === 80) {
          const id = type === 64 ? buffer.readUInt32LE(offset) : buffer.readUInt16LE(offset);
          if (id >= strings.length) reject();
          value = strings[id];
        } else if (type === 48) value = buffer.readDoubleLE(offset);
        else if (type === 112) value = buffer.readInt32LE(offset);
        else value = { 0: null, 16: true, 32: false, 96: undefined }[type];
        result.push(value);
        offset += size;
      }
    }
    return result;
  };
  return {
    strings,
    functions: Array.from({ length: count(40) }, (_, index) => {
      const start = 128 + index * 12;
      const first = bytes.readUInt32LE(start);
      const second = bytes.readUInt32LE(start + 4);
      let offset = first & 0x1ffffff;
      let size = second & 0x3fff;
      let name = (second >>> 14) & 255;
      let frameSize = bytes[start + 8];
      if (bytes[start + 11] & 32) {
        const large = offset | (name << 24);
        if (large < 0 || large + 49 > bytes.length - 20) reject();
        offset = bytes.readUInt32LE(large);
        size = bytes.readUInt32LE(large + 12);
        name = bytes.readUInt32LE(large + 16);
        frameSize = bytes.readUInt32LE(large + 28);
      }
      if (offset < cursor || offset + size > bytes.length - 20 || name >= strings.length) reject();
      return {
        name: strings[name], frameSize,
        mayReferenceStrings(ids) {
          // This only selects candidates. A hit must subsequently be decoded
          // at instruction boundaries before it can be treated as a key.
          const code = bytes.subarray(offset, offset + size);
          return ids.some((id) => {
            const encoded = Buffer.alloc(id < 65536 ? 2 : 4);
            encoded.writeUIntLE(id, 0, encoded.length);
            return code.includes(encoded);
          });
        },
        instructions() {
          const result = [];
          let current = offset;
          while (current < offset + size) {
            if (--instructionBudget < 0) reject();
            const address = current - offset;
            const opcode = opcodes[bytes[current++]];
            if (!opcode) reject();
            const args = opcode[1].map((type) => {
              const widths = { Reg8: 1, Reg32: 4, UInt8: 1, UInt16: 2, UInt32: 4,
                Addr8: 1, Addr32: 4, Imm32: 4, Double: 8 };
              const width = widths[type];
              if (!width || current + width > offset + size) reject();
              const value = type === 'Double' ? bytes.readDoubleLE(current)
                : type === 'Addr8' ? bytes.readInt8(current)
                  : ['Addr32', 'Imm32'].includes(type) ? bytes.readInt32LE(current)
                    : bytes.readUIntLE(current, width);
              current += width;
              return value;
            });
            // The short DefineOwnById also uses a string ID; upstream omits
            // its disassembler annotation while annotating the Long form.
            for (const argument of opcode[0] === 'DefineOwnById' ? [3] : opcode[2]) {
              if (args[argument] >= strings.length) reject();
              args[argument] = strings[args[argument]];
            }
            result.push({ name: opcode[0], args, address });
          }
          return result;
        },
      };
    }),
    globalCodeIndex: count(36),
    hasDotenvObjectShape() {
      let keyBudget = 300000;
      for (let offset = 0; offset < shapes.length; offset += 8) {
        const length = shapes.readUInt32LE(offset + 4);
        keyBudget -= length;
        if (keyBudget < 0) reject();
        if (literals(keys, shapes.readUInt32LE(offset), length)
          .some((key) => typeof key === 'string' && /^\.env/.test(key))) return true;
      }
      return false;
    },
    object(shape, offset) {
      if (!Number.isInteger(shape) || shape < 0 || shape * 8 + 8 > shapes.length) reject();
      const keyOffset = shapes.readUInt32LE(shape * 8);
      const length = shapes.readUInt32LE(shape * 8 + 4);
      if (length > 10000) reject();
      return { keys: literals(keys, keyOffset, length), values: literals(values, offset, length) };
    },
  };
}

const getProperty = (instruction, property) => /^(?:Try)?GetById/.test(instruction.name)
  && instruction.args[3] === property;
const defines = (instruction, property) => /^DefineOwnById/.test(instruction.name)
  && instruction.args[3] === property;
const API_KEY = 'EXPO_PUBLIC_NERYTH_API_ORIGIN';
const ATTACHMENT_KEY = 'EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN';

function checkObjectSpreads(instructions, objectRegister, start, end) {
  const literalObject = (register, before, seen = new Set()) => {
    const key = `${register}:${before}`;
    if (seen.has(key)) reject();
    seen.add(key);
    for (let index = before - 1; index >= start; index -= 1) {
      const instruction = instructions[index];
      if (/^(?:Put|Define|Store|Jmp)/.test(instruction.name) || instruction.args[0] !== register) continue;
      if (instruction.name === 'Mov') return literalObject(instruction.args[1], index, seen);
      if (/^NewObject(?:WithBuffer(?:Long)?)?$/.test(instruction.name)) return;
      reject();
    }
    reject();
  };
  for (let index = start; index < end; index += 1) {
    const instruction = instructions[index];
    if (instruction.name !== 'CallBuiltin') continue;
    const target = instructions[index - 2];
    const source = instructions[index - 1];
    if (target?.name !== 'Mov' || target.args[1] !== objectRegister) continue;
    // HermesBuiltin.copyDataProperties, pinned Builtins.def index 46.
    if (instruction.args[1] !== 46 || instruction.args[2] !== 3 || source?.name !== 'Mov') reject();
    literalObject(source.args[1], index - 1);
  }
}

function literalRuntime(tables, instructions) {
  const methods = instructions.filter((instruction) => getProperty(instruction, 'createProductionMobileRuntime'));
  if (methods.length !== 1) reject();
  const method = methods[0].args[0];
  let bound;
  const apis = [];
  const attachments = [];
  for (const [index, instruction] of instructions.entries()) {
    if (!/^NewObjectWithBuffer(?:Long)?$/.test(instruction.name)) continue;
    const [register, shape, offset] = instruction.args;
    const object = tables.object(shape, offset);
    if (new Set(object.keys).size !== object.keys.length) reject();
    if (object.keys.includes('attachmentOrigin')) attachments.push(object.values[object.keys.indexOf('attachmentOrigin')]);
    if (!object.keys.includes('apiOrigin')) continue;
    const slot = object.keys.indexOf('apiOrigin');
    apis.push(object.values[slot]);
    if (!object.keys.includes('openVault')) continue;
    if (bound !== undefined || object.keys.join(',') !== 'apiOrigin,openVault,platform,deviceName,osVersion') reject();
    let called = false;
    for (const [relativeIndex, next] of instructions.slice(index + 1).entries()) {
      if (next.name === 'Call2' && next.args[1] === method && next.args[3] === register) {
        checkObjectSpreads(instructions, register, index, index + 1 + relativeIndex);
        called = true;
        break;
      }
      if (next.name === 'Ret'
          || (/^(?:Put|Define).*ById/.test(next.name) && next.args[0] === register && next.args[3] === 'apiOrigin')
          || (next.name === 'PutOwnBySlotIdx' && next.args[0] === register && next.args[2] === slot)
          || (!/^(?:Put|Define|Store|Jmp)/.test(next.name) && [register, method].includes(next.args[0]))) reject();
    }
    if (!called) reject();
    bound = object.values[slot];
  }
  if (typeof bound !== 'string' || apis.length !== 2 || apis.some((value) => value !== bound)
      || attachments.length !== 1 || typeof attachments[0] !== 'string') reject();
  return { apiOrigin: bound, attachmentOrigin: attachments[0], format: 'hermes-98-inline' };
}

function developmentEnvironment(tables) {
  const registers = new Map();
  const environments = [];
  const symbol = (name) => ({ symbol: name });
  for (const { name, args } of tables.functions[tables.globalCodeIndex].instructions()) {
    const [destination, source] = args;
    if (name === 'GetGlobalObject') registers.set(destination, symbol('global'));
    else if (name === 'NewObject') registers.set(destination, new Map());
    else if (name === 'LoadConstString' || name === 'LoadConstStringLongIndex') registers.set(destination, source);
    else if (name === 'LoadConstTrue') registers.set(destination, true);
    else if (name === 'Mov' || name === 'MovLong') registers.set(destination, registers.get(source));
    else if (/^(?:Try)?GetById/.test(name)) {
      const receiver = registers.get(source);
      const key = args[3];
      registers.set(destination, receiver instanceof Map ? receiver.get(key)
        : receiver?.symbol ? symbol(`${receiver.symbol}.${key}`) : undefined);
    } else if (/^DefineOwnById/.test(name)) {
      const receiver = registers.get(destination);
      if (receiver instanceof Map) {
        if (receiver.has(args[3])) reject();
        receiver.set(args[3], registers.get(source));
      }
    } else if (name === 'Call3'
        && registers.get(source)?.symbol === 'global.Object.defineProperties') {
      const descriptor = registers.get(args[4]);
      if (descriptor instanceof Map && (descriptor.has(API_KEY) || descriptor.has(ATTACHMENT_KEY))) {
        if (registers.get(args[2])?.symbol !== 'global.Object'
            || registers.get(args[3])?.symbol !== 'global.process.env') reject();
        const read = (key) => {
          const value = descriptor.get(key);
          if (!(value instanceof Map) || value.size !== 2 || value.get('enumerable') !== true
              || typeof value.get('value') !== 'string') reject();
          return value.get('value');
        };
        environments.push({ apiOrigin: read(API_KEY), attachmentOrigin: read(ATTACHMENT_KEY) });
      }
      registers.delete(destination);
    } else if (!/^(?:Put|Define|Store|Jmp|Declare)/.test(name)) registers.delete(destination);
  }
  if (environments.length !== 1) reject();
  return environments[0];
}

function developmentRuntime(tables, provider, instructions, inline, closure) {
  // Pinned Hermes -Og keeps a provider lexical slot for both Expo transforms:
  // env.API (dev) or a string literal (embedded) -> options.apiOrigin -> factory.
  // Hermes lowers the other fixed object spreads to copyDataProperties on this same object.
  // Expo's virtual env merges .env modules over the serializer environment.
  // Support only an empty dotenv context; a context map key (not a mention in
  // a string) makes this representation ambiguous, even for matching values.
  const dotenvIds = tables.strings.flatMap((value, index) => /^\.env[^/\\\s]*$/.test(value) ? [index] : []);
  if (dotenvIds.length > 32 || tables.hasDotenvObjectShape()) reject();
  for (const fn of tables.functions) {
    if (!fn.mayReferenceStrings(dotenvIds)) continue;
    for (const instruction of fn.instructions()) {
      if (/^DefineOwnById/.test(instruction.name) && /^\.env/.test(instruction.args[3])) reject();
    }
  }
  const definitions = instructions.filter((instruction) => defines(instruction, 'apiOrigin'));
  if (definitions.length !== 2) reject();
  const firstLoad = instructions[instructions.indexOf(definitions[0]) - 1];
  const reads = provider.filter((instruction, index) => inline
    ? /^LoadConstString(?:LongIndex)?$/.test(instruction.name)
      && firstLoad?.name === 'LoadFromEnvironment'
      && provider[index + 1]?.name === 'StoreToEnvironment'
      && provider[index + 1].args[1] === firstLoad.args[2]
    : getProperty(instruction, API_KEY));
  if (reads.length !== 1) reject();
  const readIndex = provider.indexOf(reads[0]);
  if (!inline && !getProperty(provider[readIndex - 1] ?? {}, 'env')) reject();
  const store = provider[readIndex + 1];
  if (store?.name !== 'StoreToEnvironment' || store.args[2] !== reads[0].args[0]) reject();
  const slot = store.args[1];
  const environment = store.args[0];
  const createdIndex = provider.findIndex((instruction) => instruction.name === 'CreateEnvironment'
    && instruction.args[0] === environment);
  const closureIndex = provider.indexOf(closure);
  if (closure?.args[1] !== environment || createdIndex < 0 || createdIndex >= readIndex
      || closureIndex <= readIndex) reject();
  const overwrites = (instruction, register) =>
    !/^(?:Put|Define|Store|Jmp|Declare)/.test(instruction.name) && instruction.args[0] === register;
  if (provider.slice(createdIndex + 1, closureIndex).some((instruction) => overwrites(instruction, environment))) reject();
  const aliases = (instruction, register) => /^(?:Mov|MovLong|GetEnvironment)$/.test(instruction.name)
    && instruction.args[1] === register;
  if (provider.slice(createdIndex + 1).some((instruction) => aliases(instruction, environment))) reject();
  if (provider.slice(readIndex + 2).some((instruction) => /^Store.*ToEnvironment/.test(instruction.name)
      && instruction.args[0] === store.args[0] && instruction.args[1] === slot)) reject();
  const methodIndex = instructions.findIndex((instruction) => getProperty(instruction, 'createProductionMobileRuntime'));
  const method = instructions[methodIndex]?.args[0];
  const parents = instructions.filter((instruction) => instruction.name === 'GetParentEnvironment');
  if (parents.length !== 1 || parents[0].args[1] !== 0) reject();
  const capturedEnvironment = parents[0].args[0];
  // The pinned factory reads its capture and reaches module imports at depth
  // one. Captured writes and alternative environment aliases are unsupported.
  if (instructions.some((instruction) =>
    (/^Store.*ToEnvironment/.test(instruction.name) && instruction.args[0] === capturedEnvironment)
    || (/^Mov(?:Long)?$/.test(instruction.name) && instruction.args[1] === capturedEnvironment)
    || (instruction.name === 'GetEnvironment'
      && (instruction.args[1] !== capturedEnvironment || instruction.args[2] !== 1)))) reject();
  let runtimeObject;
  for (const definition of definitions) {
    const index = instructions.indexOf(definition);
    const load = instructions[index - 1];
    if (load?.name !== 'LoadFromEnvironment' || load.args[2] !== slot || load.args[0] !== definition.args[1]) reject();
    const parentIndex = instructions.findIndex((instruction) => instruction.name === 'GetParentEnvironment'
      && instruction.args[0] === load.args[1]);
    if (parentIndex < 0 || parentIndex >= index - 1 || instructions[parentIndex].args[1] !== 0
        || instructions.slice(parentIndex + 1, index - 1).some((instruction) =>
          overwrites(instruction, load.args[1])
          || (/^Mov(?:Long)?$/.test(instruction.name) && instruction.args[1] === load.args[1]))) reject();
    if (index > methodIndex) {
      if (runtimeObject !== undefined) reject();
      runtimeObject = definition.args[0];
    }
  }
  if (runtimeObject === undefined) reject();
  const calls = instructions.filter((instruction) => instruction.name === 'Call2' && instruction.args[1] === method);
  if (calls.length !== 1) reject();
  if (calls[0].args[3] !== runtimeObject) reject();
  const callIndex = instructions.indexOf(calls[0]);
  const definitionIndex = instructions.indexOf(definitions.find((instruction) => instruction.args[0] === runtimeObject));
  checkObjectSpreads(instructions, runtimeObject, definitionIndex, callIndex);
  if (instructions.slice(definitionIndex + 1, callIndex).some((instruction) =>
    !/^(?:Put|Define|Store|Jmp)/.test(instruction.name) && [runtimeObject, method].includes(instruction.args[0]))) reject();
  const attachments = instructions.filter((instruction) => defines(instruction, 'attachmentOrigin'));
  if (attachments.length !== 1) reject();
  const attachmentIndex = instructions.indexOf(attachments[0]);
  const attachmentRead = instructions[attachmentIndex - 1];
  if (!(inline ? /^LoadConstString(?:LongIndex)?$/.test(attachmentRead?.name)
    : getProperty(attachmentRead ?? {}, ATTACHMENT_KEY))
      || attachmentRead.args[0] !== attachments[0].args[1]) reject();
  if (instructions.some((instruction) => /^(?:Put|Define).*ByVal/.test(instruction.name)
      || (/^Put.*ById/.test(instruction.name) && ['apiOrigin', 'attachmentOrigin'].includes(instruction.args[3])))) reject();
  return inline
    ? { apiOrigin: reads[0].args[1], attachmentOrigin: attachmentRead.args[1], format: 'hermes-98-inline-og' }
    : { ...developmentEnvironment(tables), format: 'hermes-98-expo-dev' };
}

export function readHermesRuntimeConfig(bytes) {
  const tables = readHermesLiteralTables(bytes);
  const providers = tables.functions.filter((value) => value.name === 'MobileRuntimeProvider');
  if (providers.length !== 1) reject();
  const provider = providers[0].instructions();
  const closures = provider.filter((instruction) => /^CreateClosure/.test(instruction.name));
  if (closures.length > 32 || new Set(closures.map((instruction) => instruction.args[2])).size !== closures.length) reject();
  const children = closures
    .map((closure) => ({ closure, body: tables.functions[closure.args[2]]?.instructions() }));
  if (children.some((value) => !value.body)) reject();
  const factories = children.filter(({ body }) => body.some((instruction) => getProperty(instruction, 'createProductionMobileRuntime')));
  if (factories.length !== 1) reject();
  const { body, closure } = factories[0];
  const result = provider.some((instruction) => getProperty(instruction, API_KEY))
    ? developmentRuntime(tables, provider, body, false, closure)
    : body.some((instruction) => defines(instruction, 'apiOrigin'))
      ? developmentRuntime(tables, provider, body, true, closure) : literalRuntime(tables, body);
  return { ...result, strings: tables.strings };
}
