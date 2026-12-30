module.exports = {
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': 'babel-jest' },
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/.aws-sam/'],
  modulePathIgnorePatterns: ['/.aws-sam/'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
};
