module ReviseImageWorkload

import Revise
import FileWatching: unwatch_folder

function exercise(root)
    file = joinpath(root, "fixture.jl")
    write(file, "body(x::Int) = 11\ndeleted(x::Int) = 80\n")
    id = Revise.tracked_pkgid(@__MODULE__)
    previous_world = Revise.worldage[]
    try
        Revise.advance_world!()
        Revise.includet(@__MODULE__, file)
        @assert Base.invokelatest(() -> body(1)) == 11
        @assert Base.invokelatest(() -> deleted(1)) == 80
        for source in ("body(x::Int) = 33\ndeleted(x::Int) = 80\n",
                       "body(x::Int) = 33\ndeleted(x::Int) = 80\nfresh(x::Int) = 90\n",
                       "body(x::Int) = 33\nfresh(x::Int) = 90\n")
            write(file, source)
            queued() = @lock Revise.revise_lock any(entry -> first(entry).info.id == id, Revise.revision_queue)
            @assert timedwait(queued, 5; pollint=0.01) === :ok
            Core.eval(@__MODULE__, Revise.revise_first(:(identity(nothing))))
            @assert isempty(Revise.queue_errors)
            @assert Base.invokelatest(() -> body(1)) == 33
            @assert Base.invokelatest(() -> hasmethod(deleted, Tuple{Int})) == occursin("deleted(", source)
            if occursin("fresh(", source)
                @assert Base.invokelatest(() -> fresh(1)) == 90
            end
        end
    finally
        Revise.worldage[] = previous_world
        @lock Revise.revise_lock begin
            delete!(Revise.watched_files, root)
            delete!(Revise.pkgdatas, id)
            delete!(Revise.CodeTracking._pkgfiles, id)
            filter!(entry -> first(entry).info.id != id, Revise.revision_queue)
        end
        unwatch_folder(root)
        yield()
    end
end

end

generating_image = ccall(:jl_generating_output, Cint, ()) != 0
if generating_image
    # The workload needs source paths before Revise initializes at process startup.
    Core.eval(ReviseImageWorkload.Revise, quote
        basebuilddir = normpath(find_basebuilddir())
        juliadir = normpath(expected_juliadir())
        basesrccache = joinpath(juliadir, "base.cache")
    end)
end
mktempdir(ReviseImageWorkload.exercise, generating_image ? "/" : tempdir())
println("image: Revise workload passed includet, body edit, new method and method deletion")
