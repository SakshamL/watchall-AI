import React, { useEffect, useState } from "react";
import HomePosterCard from "./HomePosterCard";
import { moreLikeThis } from "../Services/discovery/composer";
import { recordAvailability } from "../Services/discovery/availability";
import { trackCardClick } from "../Services/discovery/analytics";

/**
 * "More Like This" shelf for the movie and TV detail pages.
 *
 * Rendered as a normal page section (matching the Cast header styling) so it
 * blends into the existing design instead of pulling in the home-page shelf
 * chrome. The scroll container is width-constrained so it can never push the
 * rest of the page sideways.
 */
function MoreLikeThis({ seed }) {
  const [items, setItems] = useState([]);

  useEffect(() => {
    let alive = true;
    if (!seed?.id) return undefined;
    moreLikeThis(seed, 14)
      .then((result) => {
        if (alive) setItems(result);
      })
      .catch(() => {
        if (alive) setItems([]);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.id, seed?.mediaType]);

  if (items.length < 6) return null;

  return (
    <div className="mb-10 mt-10 w-full max-w-full min-w-0">
      <div className="flex items-center justify-between mb-5">
        <h2 className="text-xl font-bold">More Like This</h2>
      </div>
      <div className="scrollhide w-full max-w-full min-w-0 overflow-x-auto">
        <div className="flex gap-4 pb-2">
          {items.map((item, position) => (
            <div
              key={`related-${item.key || item.id}`}
              className="w-[152px] flex-shrink-0 sm:w-[168px] md:w-[180px]"
            >
              <HomePosterCard
                item={item}
                mediaType={item.mediaType}
                onOpen={() => {
                  recordAvailability(item, item.mediaType);
                  trackCardClick("more_like_this", item.id, position);
                }}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default MoreLikeThis;
