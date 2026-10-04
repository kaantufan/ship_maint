module.exports = {
  preset: 'jest-expo',
  roots: ['<rootDir>/tests/components', '<rootDir>/tests/kernel'],
  setupFilesAfterEnv: ['<rootDir>/tests/components/setup.ts', '<rootDir>/tests/kernel/setup.ts'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|expo-.*|@noble/.*|decode-uri-component|standard-navigation)/)',
  ],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@neryth/shared/mobile$': '<rootDir>/../shared/types/mobile/index.ts',
    '^@babel/runtime/(.*)$': '<rootDir>/node_modules/@babel/runtime/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};
