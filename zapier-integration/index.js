const authentication = require('./authentication');
const triggers = require('./triggers');
const actions = require('./actions');

const App = {
  version: require('./package.json').version,
  platformVersion: require('zapier-platform-core').version,

  authentication: authentication,

  triggers: {
    [triggers.workOrderCreated.key]: triggers.workOrderCreated,
    [triggers.workOrderCompleted.key]: triggers.workOrderCompleted,
    [triggers.slaViolation.key]: triggers.slaViolation,
    [triggers.stockLow.key]: triggers.stockLow,
  },

  actions: {
    [actions.createWorkOrder.key]: actions.createWorkOrder,
    [actions.updateWorkOrderStatus.key]: actions.updateWorkOrderStatus,
  },

  searches: {},

  creates: {},

  requestTemplate: {
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer {{bundle.authData.apiKey}}',
    },
  },
};

module.exports = App;
