import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api.js";
import { mergeDetails } from "./answerData.js";

/* GlassDollar on request, one company at a time (POST /api/solve/{job}/details). It is rate
   limited, so nothing is fetched until a reviewer asks for a row, and a row asked twice is not
   asked again. The state lives above the answer so a comparison and the export see the merged
   facts, not the ones the search started with. */
export function useRecordDetails(jobId) {
  const [byId, setById] = useState({});
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setById({}); }, [jobId]);

  const load = useCallback(async (id) => {
    if (!jobId) return;
    setById((m) => ({ ...m, [id]: { loading: true } }));
    try {
      const d = await api.solveDetails(jobId, id);
      if (alive.current) setById((m) => ({ ...m, [id]: { ...d, loading: false } }));
    } catch (e) {
      if (alive.current) setById((m) => ({ ...m, [id]: { loading: false, error: e.message } }));
    }
  }, [jobId]);

  const merge = useCallback((record) => mergeDetails(record, byId[record.id]), [byId]);
  return { byId, load, merge };
}
