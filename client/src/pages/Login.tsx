import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { loginSchema } from "@nb/shared";
import type { z } from "zod";
import { api, errorText } from "../lib/api";
import { Button, Field, Input, Notice } from "../components/ui";

type Form = z.infer<typeof loginSchema>;

export function LoginPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { register, handleSubmit, formState } = useForm<Form>({
    resolver: zodResolver(loginSchema),
  });
  const login = useMutation({
    mutationFn: (v: Form) => api.post("/auth/login", v),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      navigate("/usage", { replace: true });
    },
  });

  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2.5">
          <img src="/favicon.svg" alt="" className="size-8" />
          <span className="text-lg font-bold tracking-tight">
            Nessrine Platform
          </span>
        </div>
        <h1 className="text-[22px] font-bold">Sign in</h1>
        <p className="mt-1 text-ink-2">Administration dashboard</p>
        <form
          className="mt-6 space-y-4"
          onSubmit={handleSubmit((v) => login.mutate(v))}
          noValidate
        >
          {login.isError && (
            <Notice tone="bad">{errorText(login.error)}</Notice>
          )}
          <Field
            label="Email"
            htmlFor="email"
            error={formState.errors.email?.message}
          >
            <Input
              id="email"
              type="email"
              autoComplete="username"
              {...register("email")}
            />
          </Field>
          <Field
            label="Password"
            htmlFor="password"
            error={formState.errors.password?.message}
          >
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              {...register("password")}
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            className="w-full"
            loading={login.isPending}
          >
            Sign in
          </Button>
        </form>
      </div>
    </div>
  );
}
