const authentication = require('./authentication');
const triggers = require('./triggers');
const actions = require('./actions');
const { afterResponse } = require('./http');

module.exports = {
  version: require('./package.json').version,
  platformVersion: require('zapier-platform-core').version,
  authentication,
  beforeRequest: [],
  afterResponse: [afterResponse],
  triggers: {
    [triggers.workOrderCreated.key]: triggers.workOrderCreated,
  },
  searches: {},
  creates: {
    [actions.createWorkOrder.key]: actions.createWorkOrder,
  },
  requestTemplate: {
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer {{bundle.authData.apiKey}}',
    },
  },
};
