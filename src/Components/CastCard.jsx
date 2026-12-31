import React from "react";
import { Link } from "react-router-dom";

function CastCard(props) {
  return (
    <>
      <Link>
        <div className="w-full flex flex-col items-center">
          <div className="img-skeleton w-full aspect-[2/3] max-w-[120px] rounded-[12px] overflow-hidden border-[1px] border-[#6f9fe656]">
            <img
              src={props.image}
              alt={props.name}
              loading="lazy"
              decoding="async"
              className="w-full h-full rounded-[12px] object-cover img-fade-in"
              onLoad={(e) => e.target.classList.add("loaded")}
              onError={(e) => { e.target.src = "/placeholder.png"; }}
            />
          </div>
          <p className="text-center text-[12px] pr-[2px] pl-[2px] mt-[4px] krub-regular line-clamp-1">
            {props.name}
          </p>
          <p className="text-center text-[11px] text-[#ffffff7e] mt-[1px] krub-regular line-clamp-1">
            {props.char}
          </p>
        </div>
      </Link>
    </>
  );
}

export default CastCard;
