const performAuthTest = async (z, bundle) => {
  let apiUrl;
  try {
    apiUrl = new URL(bundle.authData.apiUrl);
  } catch {
    throw new Error('External API URL must be a valid HTTPS URL ending in /api/external.');
  }
  if (
    apiUrl.protocol !== 'https:'
    || apiUrl.username
    || apiUrl.password
    || apiUrl.search
    || apiUrl.hash
    || apiUrl.pathname.replace(/\/+$/, '') !== '/api/external'
  ) {
    throw new Error('External API URL must be a valid HTTPS URL ending in /api/external.');
  }
  const response = await z.request({
    url: `${apiUrl.origin}/api/external/auth`,
    method: 'GET',
  });
  if (response.status >= 400) response.throwForStatus?.();
  const identity = response.data?.data;
  if (!identity?.tenantId || !Array.isArray(identity.permissions) || identity.permissions.length === 0 || !Array.isArray(identity.facilityIds) || identity.facilityIds.length === 0) {
    throw new Error('The API key did not return a tenant, permissions and non-empty facility scope. Assign least-privilege scope before connecting Zapier.');
  }
  return {
    tenantId: identity.tenantId,
    name: identity.name,
    permissions: identity.permissions,
    facilityIds: identity.facilityIds,
  };
};

module.exports = {
  type: 'custom',
  fields: [
    {
      key: 'apiUrl',
      label: 'External API URL',
      type: 'string',
      required: true,
      default: 'https://api.neryth.io/api/external',
      helpText: 'The Neryth scoped external API base URL, ending in /api/external.',
    },
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      required: true,
      helpText: 'A least-privilege Neryth API key scoped to the required facilities.',
    },
  ],
  test: performAuthTest,
  connectionLabel: '{{bundle.authData.apiUrl}} (facility-scoped)',
};
