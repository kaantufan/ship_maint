module.exports = {
  type: 'custom',
  fields: [
    {
      key: 'apiUrl',
      label: 'API URL',
      type: 'string',
      required: true,
      default: 'https://api.neryth.io/v1',
      helpText: 'Your Neryth API endpoint URL',
    },
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'string',
      required: true,
      helpText: 'Your Neryth API key (found in Settings > Integrations)',
    },
  ],
  test: {
    url: '{{bundle.authData.apiUrl}}/health',
  },
  connectionLabel: '{{bundle.authData.apiUrl}}',
};
