const path = require('path');

// mopro_bindings is fetched by scripts/fetch-mopro.sh and linked as a local
// package (`file:./mopro_bindings`); autolinking is pointed at it explicitly.
module.exports = {
  dependencies: {
    'mopro-ffi': {
      root: path.join(__dirname, 'mopro_bindings'),
      platforms: {ios: {}, android: {}},
    },
    // The per-import key and the mobile ID app launch (native/kproof-native).
    'kproof-native': {
      root: path.join(__dirname, 'native/kproof-native'),
      platforms: {
        ios: {},
        android: {
          packageImportPath: 'import com.masselabs.kproof.nativebridge.KProofNativePackage;',
          packageInstance: 'new KProofNativePackage()',
        },
      },
    },
  },
  assets: ['./assets/fonts'],
};
