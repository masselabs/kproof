module.exports = {
  root: true,
  extends: '@react-native',
  // Not our code: `vendor/bundle` is the Ruby gems Bundler installs for the iOS
  // build (CocoaPods and its documentation templates, with their own browser
  // JavaScript); build outputs are generated.
  ignorePatterns: ['vendor/', 'ios/build/', 'ios/Pods/', 'android/build/', 'android/app/build/'],
  rules: {
    // The base config's options, plus ignoreRestSiblings:
    // `const {proof: _proof, ...rest} = vc` drops a field on purpose.
    '@typescript-eslint/no-unused-vars': [
      'error',
      {argsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', ignoreRestSiblings: true},
    ],
  },
};
