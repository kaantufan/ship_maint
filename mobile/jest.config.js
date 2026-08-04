module.exports = {
  preset: 'jest-expo',
  roots: ['<rootDir>/tests/components'],
  setupFilesAfterEnv: ['<rootDir>/tests/components/setup.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
};
