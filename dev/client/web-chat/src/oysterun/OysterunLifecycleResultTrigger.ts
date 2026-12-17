export type OysterunLifecycleResult = {
  notice_after_sign_in?: boolean;
  [key: string]: unknown;
};

type LifecycleStatusResponse = {
  lifecycle_result?: OysterunLifecycleResult | null;
};

export type ShowOysterunLifecycleResultNotice = (
  result: OysterunLifecycleResult
) => void;

/**
 * Reads the latest completed Host lifecycle result and forwards it to P450's
 * shared notice presenter. The presenter owns operation_id+completed_at
 * deduplication; P437 only owns when this read is triggered.
 */
export async function showLatestOysterunLifecycleResultNotice({
  request,
  showNotice,
}: {
  request: () => Promise<LifecycleStatusResponse>;
  showNotice: ShowOysterunLifecycleResultNotice;
}): Promise<boolean> {
  const payload = await request();
  const result = payload?.lifecycle_result;
  if (!result || typeof result !== 'object' || result.notice_after_sign_in === false) {
    return false;
  }
  showNotice(result);
  return true;
}
