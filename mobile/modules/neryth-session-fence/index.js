'use strict';

let nativeModule;

function moduleInstance() {
  nativeModule ??= require('expo-modules-core').requireNativeModule('NerythSessionFence');
  return nativeModule;
}

exports.begin = (descriptor) => descriptor === undefined
  ? moduleInstance().begin()
  : moduleInstance().begin(descriptor);
exports.read = () => moduleInstance().read();
exports.clear = (nonce) => moduleInstance().clear(nonce);
