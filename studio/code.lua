-- The wrapper owns the transport and the libraries. The script sees only
-- the small environment below. Every call gets a new VM and an editor draft.
local function quote(s)
    assert(#s <= 8192, "Return a shorter string")
    return '"' .. string.gsub(s, '[%z\1-\31\\"]', function(c)
        if c == '"' or c == '\\' then return '\\' .. c end
        return string.format("\\u%04x", string.byte(c))
    end) .. '"'
end

-- Preserve empty lists, such as remaining after collecting the last crystal.
local array = {}
-- Only dense lists and string-keyed records can cross the boundary.
local function encode(v, depth)
    local kind = type(v)
    if kind == "nil" then return "null" end
    if kind == "boolean" then return tostring(v) end
    if kind == "number" then
        assert(v > -math.huge and v < math.huge, "Return a finite number")
        return tostring(v)
    end
    if kind == "string" then return quote(v) end
    assert(kind == "table", "Return a JSON value")
    depth = (depth or 0) + 1
    assert(depth <= 12, "Nested or cyclic result")
    local parts, n = {}, 0
    local list = v[1] ~= nil or getmetatable(v) == array
    for k, value in pairs(v) do
        n = n + 1
        if list then
            assert(math.type(k) == "integer" and k >= 1 and k <= #v, "Expected a dense list")
            parts[k] = encode(value, depth)
        else
            assert(type(k) == "string", "Expected a record or a dense list")
            parts[n] = quote(k) .. ":" .. encode(value, depth)
        end
    end
    if list then
        assert(n == #v, "Expected a dense list")
        return "[" .. table.concat(parts, ",") .. "]"
    end
    return "{" .. table.concat(parts, ",") .. "}"
end

-- Blood supplies only compact records of integers, booleans, identifiers,
-- hex colors, pixel rows and lines of its own source. Never evaluate a reply as Lua source.
local function decode(text)
    local pos = 1
    local function read()
        local first = string.sub(text, pos, pos)
        if first == '"' then
            local start = pos + 1
            local close = start
            while string.sub(text, close, close) ~= '"' do
                assert(close <= #text)
                close = close + (string.sub(text, close, close) == "\\" and 2 or 1)
            end
            pos = close + 1
            return (string.gsub(string.sub(text, start, close - 1), '\\(["\\/])', "%1"))
        end
        if first == "{" or first == "[" then
            local object = first == "{"
            local endchar = object and "}" or "]"
            local t = object and {} or setmetatable({}, array)
            pos = pos + 1
            while string.sub(text, pos, pos) ~= endchar do
                local key = #t + 1
                if object then
                    key = read()
                    assert(string.sub(text, pos, pos) == ":")
                    pos = pos + 1
                end
                t[key] = read()
                if string.sub(text, pos, pos) == "," then pos = pos + 1 end
            end
            pos = pos + 1
            return t
        end
        local finish = string.find(text, "[,%]}]", pos) or #text + 1
        local value = string.sub(text, pos, finish - 1)
        pos = finish
        if value == "true" then return true end
        if value == "false" then return false end
        if value == "null" then return nil end
        return assert(tonumber(value))
    end
    local result = read()
    assert(pos == #text + 1)
    return result
end

local function call(op, arg)
    exchange(encode({op=op, arg=arg}))
    return decode(input())
end
local function change(edit) return call("change", edit) end
local picture
local strings = {
    sub=string.sub, byte=string.byte, char=string.char, len=string.len,
    upper=string.upper, lower=string.lower, reverse=string.reverse,
    find=function(s, part, start) return string.find(s, part, start, true) end
}
-- The colon form of a string method must have the same allowlist.
getmetatable("").__index = strings
local env = {
    assert=assert, error=error, type=type, ipairs=ipairs, pairs=pairs, next=next,
    tonumber=tonumber, tostring=function(v)
        assert(type(v) ~= "function" and type(v) ~= "table", "Expected a primitive value")
        return tostring(v)
    end,
    string=strings, table={insert=table.insert, remove=table.remove, concat=table.concat},
    math={abs=math.abs, min=math.min, max=math.max, floor=math.floor, ceil=math.ceil,
        sin=math.sin, cos=math.cos, pi=math.pi, sqrt=math.sqrt},
    status=function() return call("status") end,
    objects=function() return call("objects") end,
    select_object=function(id) return call("select", id) end,
    edit=function(e) return call("edit", e) end,
    animation=function() return call("animation") end,
    frame=function(i) return call("frame", i or 1) end,
    sheet=function(spec) return call("sheet", spec) end,
    image=function(spec) return call("image", spec) end,
    sprite=function(drawing) return call("sprite", drawing) end,
    reset=function() return call("reset") end,
    pixel=function(i,x,y,ink) return change{op="pixel",frame=i,x=x,y=y,ink=ink} end,
    color=function(ink,rgb) return change{op="color",ink=ink,color=rgb} end,
    replace=function(i,rows) return change{op="replace",frame=i,rows=rows} end,
    duplicate=function(i) return change{op="duplicate",frame=i} end,
    delete=function(i) return change{op="delete",frame=i} end,
    move=function(i,to) return change{op="move",frame=i,to=to} end,
    fps=function(n) return change{op="fps",fps=n} end,
    hold=function(i,times) return change{op="hold",frame=i,times=times} end,
    columns=function(n) return change{op="columns",columns=n} end,
    play=function() return call("play") end,
    pause=function() return call("pause") end,
    step=function(keys,ticks) return call("step",{keys=keys,ticks=ticks}) end,
    stop=function() return call("stop") end,
    undo=function() return call("undo") end,
    redo=function() return call("redo") end,
    export=function(name) return call("export", name) end,
    source=function(part,name)
        exchange(encode({op="source",arg={part=part,name=name}}))
        return input()
    end,
    locate=function(place) return call("locate", place) end,
    show=function(what)
        assert(picture == nil, "Choose one preview")
        picture = what or "scene"
    end
}

local job, err = load(input(), "=script", "t", env)
if not job then error(err, 0) end
local function finish(...)
    local n = select("#", ...)
    if n <= 1 then return encode({result=(...), picture=picture}) end
    local parts = {}
    for i=1,n do parts[i] = encode((select(i, ...))) end
    local image = picture and ',"picture":' .. encode(picture) or ""
    return '{"result":[' .. table.concat(parts, ",") .. ']' .. image .. '}'
end
return finish(job())
