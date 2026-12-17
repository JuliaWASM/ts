using Pkg

function check_manifest(manifest)
    manifest.manifest_format.major == 2 || error("Expected a v2 Manifest.toml")
    target = Pkg.Operations.dropbuild(VERSION)
    manifest.julia_version == target ||
        error("Manifest.toml uses Julia $(manifest.julia_version), expected $target")
    stdlibs = Pkg.Types.stdlibs()
    for (uuid, entry) in manifest
        isnothing(entry.path) || error("Replace path dependency $(entry.name) with a pinned tree")
        isnothing(entry.tree_hash) || continue
        haskey(stdlibs, uuid) || error("No tree hash or bundled standard library for $(entry.name)")
        name, version = stdlibs[uuid]
        entry.name == name || error("Manifest.toml names $uuid $(entry.name), expected $name")
        isnothing(entry.version) || entry.version == version ||
            error("$name: Manifest.toml pins $(entry.version), pinned Julia bundles $version")
    end
end

try
    check_manifest(Pkg.Types.read_manifest(joinpath(dirname(Base.active_project()), "Manifest.toml")))
catch err
    err isa InterruptException && rethrow()
    showerror(stderr, err)
    println(stderr, "\nResolve a fresh Manifest.toml with Julia $(Base.GIT_VERSION_INFO.commit) using --only resolve.")
    exit(1)
end

Pkg.instantiate(; platform=Base.BinaryPlatforms.Platform("wasm64", "wasi"),
                allow_build=false, allow_autoprecomp=false, update_registry=false)
