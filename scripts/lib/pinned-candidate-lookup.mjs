export function createPinnedCandidateLookup(expectedHostname, targetIp) {
  return (hostname, options, callback) => {
    if (hostname !== expectedHostname) {
      callback(new Error('Candidate commissioning DNS lookup hostname drifted.'));
      return;
    }

    const record = { address: targetIp, family: 4 };
    if (options?.all === true) callback(null, [record]);
    else callback(null, record.address, record.family);
  };
}
