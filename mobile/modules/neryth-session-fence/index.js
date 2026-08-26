'use strict';

let nativeModule;

function moduleInstance() {
  nativeModule ??= require('expo-modules-core').requireNativeModule('NerythSessionFence');
  return nativeModule;
}

exports.begin = () => moduleInstance().begin();
exports.read = () => moduleInstance().read();
exports.clear = (nonce) => moduleInstance().clear(nonce);
